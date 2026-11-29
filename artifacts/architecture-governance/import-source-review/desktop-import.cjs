'use strict';
// Run with the project's Electron binary and built dist, from its worktree.
const {app,BrowserWindow,session,dialog}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'), fsp=fs.promises;
const path=require('node:path'), os=require('node:os'), Module=require('node:module');
const root=process.cwd(), project=Module.createRequire(path.join(root,'package.json'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mana-local-import-fingerprint-'));
let source=path.join(temp,'合成书稿.txt');
const output=path.join(temp,'novels');
const profile=path.join(temp,'user-data');fs.mkdirSync(profile);fs.mkdirSync(output);
process.env.MANA_USER_DATA_ROOT=profile;process.env.MANA_AUTOMATED_TEST='1';delete process.env.MANA_RENDERER_DEV_URL;
app.setPath('userData',profile);
if(process.platform==='darwin') app.setActivationPolicy('prohibited');
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('disable-component-update');
app.on('web-contents-created',(_event,contents)=>contents.setAudioMuted(true));
app.on('window-all-closed',()=>{});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const baseline=process.argv.includes('--baseline');
const legacy=process.argv.includes('--legacy');
const boundary=process.argv.find(arg=>arg.startsWith('--boundary='))?.split('=')[1];
const prefix='这是一份用来检查同一文件修订后的合成书稿。'.repeat(8);
const oldText='第一章 测试\n\n'+prefix+'原有结尾。', newText='第一章 测试\n\n'+prefix+'修订结尾。';
let win;
async function test(){
  fs.writeFileSync(source,oldText);assert.equal(Buffer.byteLength(oldText),Buffer.byteLength(newText));
  let reads=0;
  for(const [api,name] of [[fsp,'readFile'],[fsp,'open'],[fs,'createReadStream']]){
    const original=api[name];api[name]=function(target,...args){if(target===source)reads++;return original.call(this,target,...args);};
  }
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,cb)=>cb({cancel:true}));
  for(const [m,n] of [['fs','registerFsIpc'],['config','registerConfigIpc'],['novel','registerNovelIpc'],['modelConfig','registerModelConfigIpc'],['codex','registerCodexIpc'],['chatHistory','registerChatHistoryIpc'],['offlineLog','registerOfflineLogIpc'],['import','registerImportIpc']]) project('./src/main/ipc/'+m)[n]();
  project('./src/main/codex-runtime').getCodexSessionService().accountStatus=async()=>({account:null});
  // Keep only the native file picker and external model synthetic.
  dialog.showOpenDialog=async(...args)=>{
    const options=args.find(arg=>arg?.properties)||{};
    return {canceled:false,filePaths:options.properties?.includes('openDirectory')?[output]:[source]};
  };
  const analysis=project('./src/main/import/analysisJobs'), tasks=project('./src/domain/importAnalysisTasks.json');
  analysis.startAnalyses=async()=>({runIds:[],taskIds:[]});
  analysis.finalizeAnalyses=async()=>({status:'complete',domains:tasks.map(({id})=>({taskId:id,status:'complete'})),characters:0,factions:0,timeline:0,lore:0,outline:0,style:0});
  const staging=project('./src/main/import/stagingProject');
  const {ImportSagaService}=project('./src/main/import/importSaga');
  const initial=await new ImportSagaService().start({filePaths:[source]});
  assert.equal(initial.state,'staged'); assert.equal((await staging.getStagingProject(initial.importId)).chapters[0].content,oldText);
  if(!baseline)assert.equal(reads,1,'ordinary source-file start should read the source once');const initialReads=reads;
  let legacyId, legacyFile, legacyBody;
  const service=new ImportSagaService();
  if(legacy){
    legacyFile=path.join(temp,'旧书稿.txt');
    legacyBody='这是一份只有旧暂存记录、仍可手工恢复的合成书稿。';
    await fsp.writeFile(legacyFile,legacyBody);
    const staged=await staging.createStagingProject({sourceFiles:[legacyFile],chapters:[{title:'旧稿章节',content:legacyBody}],metadata:{title:'历史暂存合成书稿'}});
    legacyId=staged.importId;
    const reg=path.join(profile,'import-staging','staging-registry.json');
    const registry=JSON.parse(await fsp.readFile(reg,'utf8'));
    const bytes=Buffer.from(legacyBody);
    registry.projects.find(p=>p.id===legacyId).sourceFingerprint=require('node:crypto').createHash('sha256').update(legacyFile+':'+bytes.length+':'+bytes.toString('base64').slice(0,256)).digest('hex');
    await fsp.writeFile(reg,JSON.stringify(registry));
    assert.equal(await service.store.findByImportId(legacyId),null);
  }
  win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,paintWhenInitiallyHidden:true,width:1280,height:900,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  win.webContents.setAudioMuted(true);
  const js=body=>win.webContents.executeJavaScript(body);
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  const renderer=process.env.MANA_QA_RENDERER_DIST||path.join(root,'dist');
  await win.loadFile(path.join(renderer,'index.html'));
  await js("void (window.__testButton=label=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&!b.disabled))");
  const wait=async(f,label)=>{for(let j=0;j<90;j++){const val=await js('Boolean('+f+')');if(val)return;await delay(95);}throw new Error('UI state did not reach '+label+'; last visible text '+(await js('document.body.innerText')).slice(-500));};
  const click=async(label)=>{const q='window.__testButton('+JSON.stringify(label)+')';await wait(q,label);await js(q+'.click()');};
  const shot=async name=>{await delay(220);assert.equal(win.isVisible(),false);assert.equal(win.isFocused(),false);assert.equal(win.webContents.isAudioMuted(),true);await fsp.writeFile(path.join(__dirname,name+'.png'),(await win.webContents.capturePage()).toPNG());};
  const open=async()=>{const q='document.querySelector(\'[data-testid="workspace-switcher-trigger"]\')';await wait(q,'project picker');await js(q+'.click()');await click('导入外部小说文件');};
  const pick=async()=>{await click('点击选择文件');await click('解析文件');};
  await open();
  if(legacy){
    const button='document.querySelector('+JSON.stringify('[data-testid="import-restore-'+legacyId+'"]')+')';
    await wait(button,'legacy recovery row');
    assert.equal(await service.store.findByImportId(legacyId),null,'merely listing legacy staging must not adopt it');
    assert.ok((await js(button+'.textContent')).includes('历史暂存合成书稿'));
    await shot('source-legacy-recovery');
    await js(button+'.click()');
    await wait("document.querySelector('[data-testid=\"import-run-snapshot\"][data-import-state=\"review\"]')",'restored historical project entered review');
    assert.equal((await staging.getStagingProject(legacyId)).chapters[0].content,legacyBody);
    assert.equal((await service.store.findByImportId(legacyId)).state,'review');
    assert.equal((await staging.checkDuplicateImport([legacyFile])).isDuplicate,false);
    console.log('PASS desktop hidden/muted legacy restore: an orphan with a real weak digest appeared once in the existing recovery list; listing performed no adoption; normal click recovered its text, entered review, and did not falsely claim a duplicate.');
    return;
  }
  if(boundary){
    assert.ok(['empty','unicode'].includes(boundary));
    const empty=boundary==='empty';
    const filename=empty?'空文件.txt':'第01章 空格-月🌙-한글-日本語.txt';
    const raw=empty?'':'# 月下相逢\n\n莉音抬头。';
    source=path.join(temp,filename);await fsp.writeFile(source,raw);
    await pick();
    const panel="document.querySelector('[data-testid=\"import-source-preview\"]')";
    await wait(panel,'source content preview');
    assert.ok((await js(panel+".querySelector('summary').textContent")).includes('未分章正文'));
    assert.equal(await js(panel+".querySelector('pre').textContent"),raw);
    await click('下一步');await click('选择父目录');await click('开始导入并分析');
    await wait("document.querySelector('[data-testid=\"import-run-snapshot\"][data-import-state=\"review\"]')",'boundary source reached review');
    const entry=(await staging.listStagingProjects()).find(row=>row.sourceFiles.includes(source));
    assert.ok(entry);
    const staged=await staging.getStagingProject(entry.id);
    assert.deepEqual(staged.novelMeta.importMeta.sourceFiles,[source]);
    assert.equal(staged.chapters[0].title,empty?'':'月下相逢');
    assert.equal(staged.chapters[0].content,empty?'':'莉音抬头。');
    await click('审阅后创建项目');
    let promoted;
    for(let attempt=0;attempt<100;attempt++){
      const run=await service.store.findByImportId(entry.id);
      if(run?.state==='completed'){promoted=run.result;break;}
      await delay(100);
    }
    assert.ok(promoted?.id,'promotion returned its durable project receipt');
    assert.equal(await fsp.readFile(path.join(promoted.dir,'chapters','chapter-001.md'),'utf8'),raw,'formal chapter preserves the exact source bytes');
    assert.equal(win.isVisible(),false);assert.equal(win.isFocused(),false);assert.equal(win.webContents.isAudioMuted(),true);
    console.log('PASS actual desktop '+boundary+' import: file chooser, unassigned preview, stage display, author review, final project exact bytes.');
    return;
  }
  await pick();
  await wait("window.__testButton('复用已有结果')",'unchanged source offered real reuse');
  if(!baseline)assert.equal(reads-initialReads,1,'duplicate decision should use the same source capture as preview');const oldReads=reads;
  await click('取消');await fsp.writeFile(source,newText);
  // File remains selected in the wizard; parse the user's revised bytes again.
  await click('解析文件');
  if(baseline){
    await wait("window.__testButton('复用已有结果')",'old erroneous duplicate');
    await shot('source-old-false-duplicate');
    console.log('REPRO baseline duplicate modal after equal-length revised ending; its prior stage contains old bytes.');
    return;
  }
  await wait("document.querySelector('[data-testid=\"import-source-preview\"]')",'new edition preview');
  await js("document.querySelector('[data-testid=\"import-source-preview\"] details').open=true");
  const preview=await js("document.querySelector('[data-testid=\"import-source-preview\"] pre').textContent");
  assert.ok(preview.includes('修订结尾'));assert.ok(!preview.includes('原有结尾'));
  assert.equal(reads-oldReads,1,'parsing the edited file should require one capture');const previewReads=reads;
  await shot('source-revised-preview');
  // Change source after author has previewed the revised text, before pressing start.
  await fsp.writeFile(source,oldText);
  await click('下一步');await click('选择父目录');await click('开始导入并分析');
  await wait("document.querySelector('[data-testid=\"import-run-snapshot\"][data-import-state=\"review\"]')",'revised preview actually staged');
  const stageList=await staging.listStagingProjects(),current=stageList.find(row=>row.id!==initial.importId);
  assert.ok(current);assert.equal((await staging.getStagingProject(current.id)).chapters[0].content,newText);
  assert.equal(reads,previewReads,'persisting the preview should not re-read the selected file');
  assert.equal((await staging.checkDuplicateImport([source])).existingImportId,initial.importId);
  await fsp.writeFile(source,newText);
  assert.equal((await staging.checkDuplicateImport([source])).existingImportId,current.id);
  await shot('source-revised-review');
  console.log('PASS desktop hidden/muted actual intake: identical bytes recognized, revised edition previewed, second edit after preview did not change staged text or misassign either duplicate identity.');
}
app.whenReady().then(test).then(()=>done(0),e=>{console.error(e.stack);done(1);});
function done(code){if(win&&!win.isDestroyed())win.destroy();try{fs.rmSync(temp,{recursive:true,force:true});}finally{app.exit(code);}}
