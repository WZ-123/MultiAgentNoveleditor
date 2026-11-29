'use strict';
// Manual acceptance of the two user-visible scan entry points with a paired
// headless browser. Use a locally built dist and an isolated, synthetic book.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const project = Module.createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

async function run() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'mana-paired-scan-browser-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temporary,'data');
  process.env.MANA_AUTOMATED_TEST = '1';
  delete process.env.MANA_RENDERER_DEV_URL;
  const previous = Module._load;
  let remote, browser, started = false;
  try {
    await fs.access(path.resolve('dist/index.html'));
    const electron = {ipcMain:{handle(){}},webContents:{getAllWebContents:()=>[]},app:{isPackaged:false,getVersion:()=>'0.0.0',getPath:()=>process.env.MANA_USER_DATA_ROOT}};
    Module._load = function(id,...args) { if(id==='electron') return electron; return previous.call(this,id,...args); };
    const api = project('./src/main/lan/ipcBridge'); api.install();
    // No background startup or real sign-in, provider discovery or model.
    for (const [m,n] of [['fs','registerFsIpc'],['config','registerConfigIpc'],['novel','registerNovelIpc'],['modelConfig','registerModelConfigIpc'],['codex','registerCodexIpc'],['chatHistory','registerChatHistoryIpc'],['offlineLog','registerOfflineLogIpc'],['import','registerImportIpc']]) project('./src/main/ipc/'+m)[n]();
    const names=['chapter-001.md','chapter-002.md'];
    const contents=['第一章。此处仅有合成验收正文。','第二章。此处是独立的合成正文。'];
    const novels=project('./src/main/store/novels'), data=project('./src/main/store/novelData');
    const record=await novels.createNovel({dir:path.join(temporary,'book'),title:'配对扫描验收'});
    for(let i=0;i<names.length;i++) await data.writeChapterWithMeta(record.dir,names[i],contents[i],{volume:1,section:1});
    const formalBytes=await Promise.all(names.map(f=>fs.readFile(path.join(record.dir,'chapters',f),'utf8')));
    await novels.saveNovelMeta(record.id,{structure:{version:2,volumes:[{id:'v',name:'第一卷',sections:[{id:'s',name:'第一节',chapterFiles:names}]}]}});
    await novels.openNovel(record.id);
    const analysis = project('./src/main/import/analysisJobs');
    const catalog = project('./src/domain/importAnalysisTasks.json');
    const analysisSeen = [];
    analysis.startAnalyses=async staging=>{
      analysisSeen.push(staging);
      return {runIds:[],taskIds:[]};
    };
    analysis.finalizeAnalyses=async()=>({status:'complete',domains:catalog.map(({id})=>({taskId:id,status:'complete'})),characters:0,factions:0,timeline:0,lore:0,outline:0,style:0});
    const testModelSwitch=process.argv.includes('--model-switch');
    const service=project('./src/main/codex-runtime').getCodexSessionService();
    const config=project('./src/main/modelConfig');
    service.accountStatus=async()=>({account:testModelSwitch?{type:'chatgpt',email:'fixture@example.invalid'}:null});
    if(testModelSwitch){
      const available=await config.saveCodexSubscription(['fixture-a','fixture-b'].map(id=>({id,capabilities:{reasoningEfforts:['high']}})));
      await config.setActive({connectionId:'codex-subscription',modelId:'fixture-a',reasoningEffort:'high'},available.revision);
    }
    remote=project('./src/main/lan/remoteServer');
    const status=await remote.start({host:'127.0.0.1',port:0}); started=true;
    const origin='http://127.0.0.1:'+status.port;
    browser=await chromium.launch({headless:true,args:['--mute-audio','--disable-background-networking','--disable-component-update']});
    const ctx=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});
    await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await ctx.newPage();page.setDefaultTimeout(11000);
    page.on('pageerror', e=>console.error('render error:',e.message.slice(0,250)));
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.locator('#code').fill(String(status.accessCode)); await page.getByRole('button',{name:'连接'}).click();
    const menu=page.getByTestId('workspace-switcher-trigger');
    await menu.waitFor();
    if(!(await menu.innerText()).includes('配对扫描验收')){
      await menu.click(); await page.locator('[data-novel-id="'+record.id+'"]').getByTestId('switch-novel').click();
      await menu.filter({hasText:'配对扫描验收'}).waitFor();
    }
    const seen=[]; page.on('request',r=>{if(r.url()===origin+'/api/rpc'){const packet=r.postDataJSON(); if(packet?.channel==='mana:import:scanExisting') seen.push(packet.payload)}});
    for(const wholeBook of [true,false]){
      if(wholeBook){await menu.click();await page.getByRole('button',{name:'导入外部小说文件'}).click();await page.getByTestId('scan-existing-chapters').click();}
      else{await page.locator('[data-chapter-file="chapter-002.md"]').first().click();await page.getByTestId('supplement-chapter-data').click();}
      try { await page.locator('[data-testid="import-run-snapshot"][data-import-state="review"]').waitFor(); }
      catch(error){await page.screenshot({path:path.join(__dirname,wholeBook?'all-scan-failed.png':'chapter-scan-failed.png')});console.error('browser body excerpt', (await page.locator('body').innerText()).slice(-750));throw error;}
      assert.equal(seen.at(-1).novelId,record.id);assert.deepEqual(seen.at(-1).options,wholeBook?{}:{chapterNames:[names[1]]});
      const stage=analysisSeen.at(-1);assert.ok(stage);
      const files=(await fs.readdir(path.join(stage,'chapters'))).filter(f=>f.endsWith('.md')).sort();
      assert.deepEqual(await Promise.all(files.map(f=>fs.readFile(path.join(stage,'chapters',f),'utf8'))),wholeBook?formalBytes:[formalBytes[1]]);
      assert.deepEqual(await Promise.all(names.map(f=>fs.readFile(path.join(record.dir,'chapters',f),'utf8'))), formalBytes);
      await page.screenshot({path:path.join(__dirname,wholeBook?'all-scan.png':'chapter-scan.png')});
      await page.getByTestId('import-run-cancel').click();await page.getByTestId('import-cancelled').getByRole('button',{name:'关闭'}).click();
      console.log('PASS paired headless scan button, persisted staging, formal text readback and cancel:',wholeBook?'all chapters':'selected chapter');
    }
    assert.equal(analysisSeen.length,2);assert.equal(seen.length,2);
    if(testModelSwitch){
      // Only account identity and the simulated turn's terminal action are
      // fixtures. The dialog, paired RPC, busy check and configuration are real.
      const runId='synthetic-busy-writing';
      service.activeRuns.set(runId,{runId});
      let interrupts=0;
      service.interrupt=async ({runId:id})=>{assert.equal(id,runId); interrupts++;service.activeRuns.delete(id);return {interrupted:true};};
      const choose=page.getByRole('button',{name:'使用此模型',exact:true});
      await page.locator('[title="模型配置"]').click();
      await page.getByRole('button',{name:'添加模型服务',exact:true}).click();
      await page.getByRole('button',{name:'订阅登录',exact:true}).click();
      await page.getByTestId('codex-subscription-setup').getByTestId('select-model-fixture-b').click();
      for(const accept of [false,true]){
        const dialogSeen=page.waitForEvent('dialog').then(async dialog=>{
          assert.equal(dialog.type(),'confirm');
          assert.match(dialog.message(),/取消当前任务并切换模型/u);
          if(accept) await dialog.accept(); else await dialog.dismiss();
        });
        await Promise.all([dialogSeen,choose.click()]);
        if(accept) await page.getByTestId('active-model-summary').filter({hasText:'fixture-b'}).waitFor();
        else await page.getByRole('alert').filter({hasText:'Codex turn'}).waitFor();
        assert.equal((await config.publicSnapshot()).activeSelection.modelId,accept?'fixture-b':'fixture-a');
        assert.equal(interrupts,accept?1:0);
        await page.screenshot({path:path.join(__dirname,accept?'model-switch-accepted.png':'model-switch-declined.png'),animations:'disabled'});
      }
      console.log('PASS paired UI model switch refusal and confirmation, persisted selection and interruption count; synthetic account and turn');
    }
  } finally {
    if(browser) await browser.close();
    if(started) await remote.stop();
    Module._load=previous;
    await fs.rm(temporary,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error.stack||error);process.exitCode=1});
