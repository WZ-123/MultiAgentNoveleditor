'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function({win,ui,shot,out,service,evidence}) {
  const dir=process.env.MANA_EXISTING_SCAN_DIR,phase=process.env.MANA_EXISTING_SCAN_PHASE||'full';
  assert.ok(dir.includes('mana-import-enrichment-live-ui-')&&dir.endsWith('/real-novel-projects/peter-rabbit-import'));assert.ok(['full','write'].includes(phase));
  const phaseOut=path.join(out,phase);await fs.mkdir(phaseOut,{recursive:true});
  const write=(name,value)=>fs.writeFile(path.join(phaseOut,name+'.json'),JSON.stringify(value,null,2)+'\n');
  const stateFile=path.join(phaseOut,'phase-state.json');let state;
  try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  if(state)assert.equal(state.dir,dir,'exact scan owner');
  else {state={dir,phase,startedAt:new Date().toISOString()};await write('phase-state',state);}
  const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels'),reviews=require('../src/main/import/reviewStore');
  const saga=new(require('../src/main/import/importSaga').ImportSagaService)(),merge=require('../src/main/import/mergeEngine');
  const entry=await novels.importExistingNovel(dir);await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id});
  win.setSize(1440,960);win.webContents.setAudioMuted(true);assert.equal(win.isVisible(),false);
  await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
  await ui(`await wait(()=>document.querySelector('[data-testid="codex-status"]')?.innerText.includes('deepseek-flash'),'DeepSeek active',120000);await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'real project');`);
  const snap=async()=>{const files={};async function visit(relative){let entries;try{entries=await fs.readdir(path.join(dir,relative),{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return;throw error;}for(const file of entries){const rel=path.join(relative,file.name);if(file.isDirectory())await visit(rel);else{const bytes=await fs.readFile(path.join(dir,rel));files[rel]={base64:bytes.toString('base64'),sha256:crypto.createHash('sha256').update(bytes).digest('hex')};}}}for(const relative of ['chapters','characters','world','timeline','factions','outlines','style','sources','.mana/analysis-sources'])await visit(relative);return files;};
  let before;
  try{before=JSON.parse(await fs.readFile(path.join(phaseOut,'before-bytes.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;before=await snap();await write('before-bytes',before);await write('before-cards',await data.listCharacters(dir));}
  async function oldReferences() {
    let checked=0;const seen=new Set(),ledgerIds=new Set();
    async function checkSource(source) {
      assert.equal(source.quoteExists,true,'old ledger source is anchored');assert.ok(source.sourceFile&&!source.sourceFile.split(/[\\/]/u).includes('..'));
      assert.ok(source.citations.length,'old ledger source has full citations');
      const bytes=await fs.readFile(path.join(dir,source.sourceFile));if(!before[source.sourceFile]){before[source.sourceFile]={base64:bytes.toString('base64'),sha256:crypto.createHash('sha256').update(bytes).digest('hex')};await write('before-bytes',before);}assert.equal(bytes.toString('base64'),before[source.sourceFile].base64,'original cited source bytes preserved');const text=bytes.toString('utf8');
      for(const citation of source.citations){assert.equal(citation.quoteExists,true);assert.ok(Number.isInteger(citation.sourceStart)&&citation.sourceStart>=0);assert.ok(typeof citation.quote==='string'&&citation.quote.length);assert.equal(text.slice(citation.sourceStart,citation.sourceStart+citation.quote.length),citation.quote,'old citation exact offset');checked++;}
    }
    async function visit(value) {
      if(!value||typeof value!=='object')return;
      for(const id of value._factReviewHistory||[])if(!ledgerIds.has(id))await visit({_factReviewId:id});
      if(value._factReviewId&&!ledgerIds.has(value._factReviewId)) {
        ledgerIds.add(value._factReviewId);const rel='.mana/reviews/'+value._factReviewId+'.json',bytes=await fs.readFile(path.join(dir,rel));
        if(!before[rel]){before[rel]={base64:bytes.toString('base64'),sha256:crypto.createHash('sha256').update(bytes).digest('hex')};await write('before-bytes',before);}
        assert.equal(bytes.toString('base64'),before[rel].base64,'original review ledger bytes remain unchanged');
        const ledger=await reviews.get(dir,value._factReviewId);assert.equal(ledger.root,dir);assert.equal(ledger.state,'committed');assert.ok(ledger.receipt,'old review has formal save authority');
        for(const field of ledger.fields)for(const candidate of field.candidates){
          const sources=(candidate.sources||[]).filter(source=>Array.isArray(source?.citations));assert.ok(sources.length,'old accepted candidate retains checked sources');
          for(const source of sources)await visit(source);
          if(field.jsonl)for(const [key,entries] of Object.entries(candidate.value._analysisCandidates||{}))if(key!=='id')for(const entry of entries)for(const source of entry.sources||[]){assert.ok(sources.some(checked=>JSON.stringify(checked)===JSON.stringify(source)),'timeline old field source in review projection');await visit(source);}
        }
      }
      if(value.sourceFile&&Array.isArray(value.citations)){const key=JSON.stringify(value);if(!seen.has(key)){seen.add(key);await checkSource(value);}}
      for(const child of Object.values(value))if(child&&typeof child==='object')await visit(child);
    }
    for(const [rel,file] of Object.entries(before))if(/\.jsonl?$/u.test(rel)&&!rel.startsWith('.mana/reviews/')){const text=Buffer.from(file.base64,'base64').toString('utf8');for(const value of rel.endsWith('.jsonl')?text.split('\n').filter(Boolean).map(line=>JSON.parse(line)):[JSON.parse(text)])await visit(value);}
    for(const id of ledgerIds){const rel='.mana/reviews/'+id+'.json';assert.equal((await fs.readFile(path.join(dir,rel))).toString('base64'),before[rel].base64,'read-only ledger projection preserves original bytes');}
    assert.ok(checked,'old formal evidence must be reachable through committed review ledgers');await write('old-source-check',{checked,ledgerIds:[...ledgerIds],at:new Date().toISOString()});return checked;
  }
  await oldReferences();
  const allChapters=await data.listChapters(dir);assert.ok(allChapters.length);
  if(phase==='write'){if(!state.runId&&!state.edited)state.chapterName='chapter-006.md';assert.equal(state.chapterName,'chapter-006.md','Peter narrative fixture chapter');assert.ok(allChapters.some(chapter=>chapter.name===state.chapterName));const body=await data.readChapter(dir,state.chapterName);assert.ok(body.includes('Once upon a time')&&body.includes('blackberries for supper.'),'write-after scan uses complete actual Peter narrative');}
  await write('phase-state',state);
  const shotPhase=name=>shot(phase+'-'+name);
  async function actualCard(label){const expected=(await data.listCharacters(dir)).find(card=>typeof card.background==='string'&&card.background.length);assert.ok(expected,'formal card content');await ui(`const b=await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'card entry');b.click();const card=await wait(()=>[...document.querySelectorAll('[data-resource-id]')].find(card=>card.getAttribute('data-resource-id')===${JSON.stringify(expected.id)}&&card.querySelector('[data-character-field="background"] p')?.textContent===${JSON.stringify(expected.background)}),'actual formal role content',120000);card.scrollIntoView({block:'start'});await sleep(250);`);await shotPhase(label);}
  if(state.completed)assert.equal((await saga.get(state.runId)).state,'completed','recorded scan must remain formally completed');
  const originalShot=service.runOneShot.bind(service),calls=await fs.readFile(path.join(phaseOut,'model-activity.json'),'utf8').then(JSON.parse,error=>{if(error.code==='ENOENT')return [];throw error;});assert.ok(Array.isArray(calls),'prior model activity preserved');
  service.runOneShot=async request=>{const route=request.route||await require('../src/main/modelConfig').activeRoute();assert.equal(route.connection.kind,'api');assert.equal(new URL(route.connection.baseUrl).origin,'https://api.deepseek.com');assert.equal(route.model.id,'deepseek-flash');assert.equal(route.reasoningEffort,'max');const record={startedAt:new Date().toISOString(),modelId:route.model.id,baseUrl:route.connection.baseUrl,reasoningEffort:route.reasoningEffort,purpose:request.purpose};calls.push(record);try{const response=await originalShot(request);record.ok=true;return response;}catch(error){record.error=error.message;throw error;}finally{record.finishedAt=new Date().toISOString();await write('model-activity',calls);}};
  const scan=require('../src/main/import/existingChapterScan'),originalScan=scan.scanExistingChapters;
  scan.scanExistingChapters=async(...args)=>{const result=await originalScan(...args);state.runId=result.runId;state.importId=result.importId;await write('phase-state',state);return result;};
  async function waitCompleted(){
    const until=Date.now()+120000;let run;
    while(Date.now()<until){run=await saga.get(state.runId);if(run.state==='completed')return run;if(['failed','interrupted','cancelled','recovery_required'].includes(run.state))throw new Error(run.error?.message||'save ended in '+run.state);await sleep(200);}
    throw new Error('formal scan save has not completed: '+run?.state);
  }
  async function completeReadback(run,session){
    assert.equal(run.state,'completed',run.error?.message||run.state);
    session=await merge.getMergeSession(session?.id||run.mergeSessionId||state.mergeSessionId);assert.ok(session?.receipt,'formal merge receipt required');
    let authorSavedChapterHash;
    if(phase==='write'){
      const dependency=session.sourceDependencies?.find(dependency=>dependency.relative==='chapters/'+state.chapterName);
      assert.ok(dependency&&/^[a-f0-9]{64}$/u.test(dependency.beforeHash),'immutable scan dependency records the author-saved raw chapter');
      authorSavedChapterHash=dependency.beforeHash;
      assert.equal(state.chapterExpected,state.chapterOriginal+'\n','author edit adds only the recorded final newline');
      assert.equal(await data.readChapter(dir,state.chapterName),state.chapterOriginal+'\n','formal chapter body preserves the exact author-saved edit');
    }
    for(const [rel,file] of Object.entries(before))if(rel.startsWith('sources/')||rel.startsWith('.mana/analysis-sources/')||rel.startsWith('chapters/')){
      const bytes=await fs.readFile(path.join(dir,rel));
      if(phase==='write'&&rel==='chapters/'+state.chapterName)assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),authorSavedChapterHash,'merge preserves the actual author-saved chapter raw bytes captured before scanning');
      else assert.equal(bytes.toString('base64'),file.base64,'preserve chapter/source bytes '+rel);
    }
    const previousCards=JSON.parse(await fs.readFile(path.join(phaseOut,'before-cards.json'),'utf8')),savedCards=await data.listCharacters(dir);
    for(const old of previousCards){const saved=savedCards.find(card=>card.id===old.id);assert.ok(saved,'old character identity retained '+old.id);if(old._factReviewId)assert.ok(saved._factReviewId===old._factReviewId||saved._factReviewHistory?.includes(old._factReviewId),'old review remains reachable '+old.id);for(const clause of old._importAuthorConstraints||[])assert.ok(saved._importAuthorConstraints?.includes(clause),'old author restriction retained');for(const [field,entries] of Object.entries(old._analysisCandidates||{}))for(const value of entries)assert.ok(saved._analysisCandidates?.[field]?.some(candidate=>JSON.stringify(candidate)===JSON.stringify(value)),'old evidence candidate retained '+old.id+'.'+field);}
    const referencesChecked=await oldReferences();
    const currentReviewIds=new Set(savedCards.flatMap(card=>[card._factReviewId,...(card._factReviewHistory||[])]).filter(Boolean));
    const currentMeta=await data.readWorldMeta(dir);for(const id of [currentMeta._factReviewId,...(currentMeta._factReviewHistory||[])].filter(Boolean))currentReviewIds.add(id);
    let currentCitationsChecked=0;
    for(const id of currentReviewIds){const ledger=await reviews.get(dir,id);assert.equal(ledger.root,dir,'new review owned by formal project');assert.equal(ledger.state,'committed');for(const field of ledger.fields)for(const candidate of field.candidates){const sources=(candidate.sources||[]).filter(source=>Array.isArray(source?.citations));assert.ok(sources.length,'current candidate has checked sources');for(const source of sources){assert.equal(source.quoteExists,true);const text=await fs.readFile(path.join(dir,source.sourceFile),'utf8');for(const citation of source.citations){assert.equal(citation.quoteExists,true);assert.equal(text.slice(citation.sourceStart,citation.sourceStart+citation.quote.length),citation.quote,'new committed ledger source exact readback');currentCitationsChecked++;}}}}
    assert.ok(currentCitationsChecked);await write('current-source-check',{reviewIds:[...currentReviewIds],citationsChecked:currentCitationsChecked});
    await actualCard('saved-role');const expectedWorld=await data.readWorld(dir);assert.ok(expectedWorld.lore);await ui(`const b=await wait(()=>document.querySelector('button[title="在编辑器中打开世界观"]'),'world entry');b.click();const panel=await wait(()=>{const edit=[...document.querySelectorAll('[data-testid="data-tab-edit"]')].find(button=>button.dataset.resourceType==='world'&&button.dataset.projectId===${JSON.stringify(entry.id)});const panel=edit?.parentElement?.parentElement;return panel?.querySelector('.whitespace-pre-wrap')?.textContent===${JSON.stringify(expectedWorld.lore)}?panel:null;},'actual formal world content',120000);panel.scrollTop=0;await sleep(250);`);await shotPhase('saved-world');
    if(authorSavedChapterHash)state.authorSavedChapterHash=authorSavedChapterHash;
    state.completed=true;state.completedAt=new Date().toISOString();await write('phase-state',state);await write('formal-readback',{run,session:await merge.getMergeSession(session.id),cards:await data.listCharacters(dir),world:await data.readWorld(dir),referencesChecked,authorSavedChapterHash,modelCalls:calls});
    evidence.cases.push({name:'existing-chapter-'+phase+'-scan-review-merge-save',ok:true,runId:run.runId});console.log('TEST_PASS existing-chapter-'+phase+'-scan-review-merge-save');console.log('TEST_SUMMARY 1/1 passed, 0 failed');return {failed:0};
  }
  try {
    await actualCard('before');
    if(state.runId){
      const savedRun=await saga.get(state.runId);
      if(savedRun.state==='completed')return completeReadback(savedRun,await merge.getMergeSession(savedRun.mergeSessionId||state.mergeSessionId));
      if(savedRun.commitDecision){
        await ui(`await click('小说');await click('导入外部小说文件');const b=await wait(()=>document.querySelector('[data-testid="import-restore-${state.runId}"]'),'saved submitting scan');b.click();await wait(()=>document.querySelector('[data-testid="import-run-resume"]'),'actual commit recovery entry',120000);document.querySelector('[data-testid="import-run-resume"]').click();await wait(()=>document.querySelector('[data-import-state="completed"]')&&!document.body.innerText.includes('项目已保存，正在打开项目…'),'actual saved receipt',120000);`);
        const completed=await waitCompleted(),session=await merge.getMergeSession(completed.mergeSessionId||state.mergeSessionId);state.mergeSessionId=session.id;await write('phase-state',state);await shotPhase('recovered-receipt');await ui(`await click('完成');await wait(()=>!document.querySelector('[data-import-state="completed"]'),'saved receipt closed');`);
        return completeReadback(completed,session);
      }
    }
    if(!state.runId){
      if(phase==='full')await ui(`await click('小说');await click('导入外部小说文件');const b=await wait(()=>document.querySelector('[data-testid="scan-existing-chapters"]'),'full scan entry');b.click();`);
      else {
        if(!state.edited){
          const initial=await data.readChapter(dir,state.chapterName);state.chapterOriginal=initial;state.chapterExpected=initial+'\n';await write('phase-state',state);
          await ui(`const b=await wait(()=>document.querySelector('[data-chapter-file="${state.chapterName}"]'),'real chapter');b.click();await wait(()=>window.__manaChapterEditorView?.state.doc.toString()===${JSON.stringify(initial)},'actual chapter loaded');const view=window.__manaChapterEditorView;view.dispatch({changes:{from:view.state.doc.length,insert:${JSON.stringify('\n')}}});`);
          await shotPhase('chapter-edited');
          // The ordinary author button flushes this actual editor revision before scanning.
          state.edited=true;await write('phase-state',state);
        }else await ui(`const b=await wait(()=>document.querySelector('[data-chapter-file="${state.chapterName}"]'),'real chapter');b.click();await wait(()=>window.__manaChapterEditorView?.state.doc.toString()===${JSON.stringify(state.chapterExpected)},'saved exact chapter');`);
        await ui(`const b=await wait(()=>document.querySelector('[data-testid="supplement-chapter-data"]'),'post-write actual entry');await wait(()=>!b.disabled,'chapter enabled');b.click();`);
      }
      await ui(`await wait(()=>document.querySelector('[data-import-state="analyzing"]')||document.querySelector('[data-testid="fact-review"]'),'native scan started',120000);`);
    }else await ui(`await click('小说');await click('导入外部小说文件');const b=await wait(()=>document.querySelector('[data-testid="import-restore-${state.runId}"]'),'saved exact scan');b.click();`);
    await ui(`await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]')||button('继续 → 冲突检测与合并模式'),'scan analysis actual result',3900000);`);
    let run=await saga.get(state.runId);assert.ok(['review','merging'].includes(run.state),run.error?.message||run.state);assert.ok(run.analysisResult.domains.every(domain=>domain.status==='complete'),'all actual domains complete');
    const root=path.join(saga.stagingRoot,run.importId),pending=(await reviews.list(root)).find(review=>review.kind==='analysis');
    if(pending){
      await write('review-pending',pending);await shotPhase('review-pending');console.log('TEST_PROGRESS existing-scan-'+phase+'-review-awaiting-decisions '+pending.id);
      const choices=await waitFile(path.join(phaseOut,'review-decisions-'+pending.id+'.json'));
      for(const field of pending.fields)assert.equal(choices[field.id],0,'all candidates require semantic approval without repair');
      await require('./native-import-live-flow').approveReview(pending,phase+'-scan',{ui,shot,out:phaseOut});
      const reviewed=await reviews.get(root,pending.id);assert.equal(reviewed.state,'committed');assert.ok(reviewed.fields.every(field=>reviewed.decisions[field.id]===0));await write('review-committed',reviewed);
    }else{
      // A restart can occur after the fact ledger committed but before the
      // author entered merge mode. Do not wait for its already-closed dialog.
      const reviewId=run.analysisResult?.reviewId||[...(run.checkpoints||[])].reverse().find(checkpoint=>checkpoint.analysis?.reviewId)?.analysis.reviewId;
      assert.ok(reviewId,'restored analysis has a durable review identity');
      const reviewed=await reviews.get(root,reviewId);assert.equal(reviewed.state,'committed');assert.ok(reviewed.fields.every(field=>reviewed.decisions[field.id]===0));await write('review-committed',reviewed);
      await ui(`await wait(()=>!document.querySelector('[data-testid="fact-review"]'),'committed fact review closed',30000);`);
    }
    for(const [rel,file]of Object.entries(before))if(!(phase==='write'&&rel==='chapters/'+state.chapterName))assert.equal((await fs.readFile(path.join(dir,rel))).toString('base64'),file.base64,'analysis cannot alter formal '+rel);
    if(phase==='write')assert.equal(await data.readChapter(dir,state.chapterName),state.chapterExpected,'actual UI saved newline only');
    await ui(`if(!button('保存并退出')){if(!button('接受并进入合并模式')){await click('继续 → 冲突检测与合并模式');await wait(()=>button('接受并进入合并模式')||button('保存并退出'),'actual conflict report',120000);}if(button('接受并进入合并模式'))await click('接受并进入合并模式');}await wait(()=>button('保存并退出'),'actual merge UI',120000);`);
    run=await saga.get(state.runId);const session=await merge.getMergeSession(run.mergeSessionId);assert.ok(session?.chapterScan);assert.equal(session.novelDir,dir);state.mergeSessionId=session.id;await write('phase-state',state);
    await write('merge-pending',session);await shotPhase('merge-pending');console.log('TEST_PROGRESS existing-scan-'+phase+'-merge-awaiting-decisions '+session.id);
    const choices=await waitFile(path.join(phaseOut,'merge-decisions-'+session.id+'.json'));
    for(const item of session.items){
      const choice=choices[item.id];assert.ok(choice&&['left','right','edited'].includes(choice.decision),'explicit decision '+item.id);
      await ui(`const b=await wait(()=>[...document.querySelectorAll('button')].find(b=>b.querySelector('span.truncate')?.textContent===${JSON.stringify(item.label||item.id)}),'merge item');b.click();await sleep(150);`);
      if(Object.hasOwn(choice,'matchCharacterId'))await ui(`const s=await wait(()=>document.querySelector('select[aria-label="角色身份匹配"]'),'identity selector');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,${JSON.stringify(choice.matchCharacterId||'')});s.dispatchEvent(new Event('change',{bubbles:true}));await sleep(150);`);
      if(choice.decision==='edited'){
        assert.equal(typeof choice.content,'string');await ui(`const field=document.querySelector('fieldset');[...field.querySelectorAll('button')].find(b=>b.textContent.trim()==='编辑').click();const text=await wait(()=>[...document.querySelectorAll('textarea')].find(t=>t.closest('.absolute')),'merge edit');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(text,${JSON.stringify(choice.content)});text.dispatchEvent(new Event('input',{bubbles:true}));await sleep(100);const modal=text.parentElement;[...modal.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存').click();`);
      }else await ui(`await click(${JSON.stringify(choice.decision==='left'?'接受导入版':'接受现有版')});`);
      const until=Date.now()+30000;let durable;while(Date.now()<until){durable=(await merge.getMergeSession(session.id)).items.find(value=>value.id===item.id);if(durable.resolution===choice.decision&&durable.status==='resolved')break;await sleep(100);}assert.equal(durable.resolution,choice.decision);if(choice.decision==='edited')assert.equal(durable.resolvedContent,choice.content);
    }
    await write('merge-decided',await merge.getMergeSession(session.id));await shotPhase('merge-decided');
    await ui(`await click('保存并退出');await wait(()=>!button('保存并退出')&&!button('保存中...'),'merge formal save finished',120000);`);
    run=await waitCompleted();assert.equal(run.state,'completed',run.error?.message);assert.ok(run.result?.receipt||run.commitDecision?.receipt|| (await merge.getMergeSession(session.id)).receipt);
    return completeReadback(run,session);
  } finally {service.runOneShot=originalShot;scan.scanExistingChapters=originalScan;}
};
async function waitFile(file){const started=Date.now();while(Date.now()-started<3600000){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}await sleep(400);}throw new Error('explicit decision file required: '+file);}
