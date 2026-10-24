'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function({ui,shot,out}) {
  const fixture=path.resolve('artifacts/data-import-safety-audit/native-import-2026-10-23/peter-rabbit');
  const source=path.join(fixture,'peter-rabbit-import.md');
  const manifest=JSON.parse(await fs.readFile(path.join(fixture,'source-manifest.json'),'utf8'));
  const body=await fs.readFile(path.join(fixture,manifest.bodyFile),'utf8');
  assert.equal(crypto.createHash('sha256').update(body).digest('hex'),manifest.bodySha256);
  assert.equal(crypto.createHash('sha256').update(await fs.readFile(path.join(fixture,manifest.rawFile))).digest('hex'),manifest.rawSha256);
  const constraints=(await fs.readFile(path.join(fixture,manifest.constraintsFile),'utf8')).trim();
  const parent=path.join(process.env.MANA_USER_DATA_ROOT,'real-novel-projects');await fs.mkdir(parent,{recursive:true});
  const {dialog}=require('electron'),picker=dialog.showOpenDialog;
  dialog.showOpenDialog=async(...args)=>({canceled:false,filePaths:[args.some(arg=>arg?.properties?.includes('openDirectory'))?parent:source]});
  const saga=new(require('../src/main/import/importSaga').ImportSagaService)(),reviews=require('../src/main/import/reviewStore'),data=require('../src/main/store/novelData');
  const {approveReview}=require('./native-import-live-flow');
  const write=(name,value)=>fs.writeFile(path.join(out,name),JSON.stringify(value,null,2)+'\n');
  let run;
  try {
    await write('source-manifest.json',manifest);await fs.copyFile(source,path.join(out,'peter-rabbit-import.md'));await fs.copyFile(path.join(fixture,manifest.constraintsFile),path.join(out,'author-constraints.txt'));
    if(process.env.MANA_IMPORT_RESUME_RUN) {
      await ui(`await click('小说');await click('导入外部小说文件');const restore=await wait(()=>document.querySelector('[data-testid="import-restore-${process.env.MANA_IMPORT_RESUME_RUN}"]'),'saved import');restore.click();await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]'),'native analysis',3900000);`);
    } else {
      await ui(`await click('小说');await click('导入外部小说文件');await click('点击选择文件');await click('解析文件');await wait(()=>document.body.innerText.includes('解析完成：共'),'parsed');await click('下一步');await click('选择父目录');await click('开始导入并分析');await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]'),'native analysis',3900000);`);
    }
    run=await saga.get(process.env.MANA_IMPORT_RESUME_RUN||(await saga.store._list()).find(r=>r.sourceFiles.includes(source))?.runId);
    assert.ok(run);await write('import-run-before-review.json',run);
    const root=path.join(saga.stagingRoot,run.importId);
    for(const name of ['analysis-results.json','analysis-progress.json','analysis-summary.json'])await fs.copyFile(path.join(root,'.mana',name),path.join(out,name));
    assert.equal(run.state,'review',run.error?.message);
    assert.deepEqual(run.analysisResult.domains.map(domain=>domain.taskId).sort(),['characters','factions','outline','style','timeline','world']);
    assert.ok(run.analysisResult.domains.every(domain=>domain.status==='complete'),JSON.stringify(run.analysisResult.domains));
    const pending=(await reviews.list(root))[0];assert.ok(pending);
    await write('analysis-pending.json',pending);await shot('analysis-pending');
    const decisionFile=path.join(out,'import-analysis-decision.json');
    console.log('TEST_PENDING_IMPORT_REVIEW '+JSON.stringify({runId:run.runId,reviewId:pending.id,candidateFile:path.join(out,'analysis-pending.json'),decisionFile}));
    const start=Date.now();let decision,lastShot=start;
    while(Date.now()-start<1200000) {
      try {const stat=await fs.stat(decisionFile);assert.ok(stat.mtimeMs>=start,'approval file predates this candidate checkpoint; write a new explicit decision');decision=JSON.parse(await fs.readFile(decisionFile,'utf8'));break;}catch(error){if(error.code!=='ENOENT')throw error;}
      if(Date.now()-lastShot>=60000){await shot('analysis-awaiting-decision');lastShot=Date.now();}
      await sleep(1000);
    }
    assert.equal(decision?.approveAll,true,'actual candidate review must explicitly authorize all fields; no decisions or model data are repaired by this helper');
    await write('import-analysis-decision-observed.json',{decision,runId:run.runId,reviewId:pending.id,at:new Date().toISOString()});
    assert.equal((await saga.get(run.runId)).state,'review','decision waiting must not promote the project');
    await approveReview(pending,'analysis',{ui,shot,out});
    await ui(`await click('审阅后创建项目');await wait(()=>document.querySelector('[data-import-state="completed"]')&&document.body.innerText.includes('导入成功'),'promoted');await wait(()=>button('完成')&&!button('完成').disabled,'opened');`);
    run=await saga.get(run.runId);assert.equal(run.state,'completed');assert.ok(run.result.receipt);await shot('import-completed');await ui(`await click('完成');`);
    const cards=await data.listCharacters(run.result.dir),world=await data.readWorld(run.result.dir),timeline=await data.listTimeline(run.result.dir);
    const chapterFiles=await data.listChapters(run.result.dir),chapters=await Promise.all(chapterFiles.map(file=>data.readChapter(run.result.dir,file.name)));
    const outline=await data.readOutlineMaster(run.result.dir),style=await data.readStyleMemory(run.result.dir);
    await write('formal-import.json',{run,cards,world,timeline,chapterFiles,chapters,outline,style});
    const names=cards.map(card=>card.name+' '+(card.originalName||'')+' '+(card.aliases||[]).join(' '));
    assert.equal(names.filter(name=>/Peter|彼得/iu.test(name)).length,1,'one Peter without invented duplicate identities');
    assert.ok(names.some(name=>/McGregor|麦格雷戈|麦格雷格|麦先生/iu.test(name)),'garden owner exists');
    assert.ok(world.lore?.trim());assert.ok(timeline.length);assert.ok(outline.trim());assert.ok(style.trim());
    const text=chapters.join('\n').replace(/\r\n/g,'\n');
    for(const ending of ['Peter was not very well during the evening.','blackberries for supper.','THE END'])assert.ok(text.includes(ending),'complete novel ending lost: '+ending);
    // Verify every original story paragraph survives parsing/promotion. Whitespace
    // normalization permits chapter metadata while preserving every source word.
    const paragraphsChecked=require('./fixtures/source-paragraph-integrity')(body,text);
    const peter=cards[names.findIndex(name=>/Peter|彼得/iu.test(name))],limits=(peter._importAuthorConstraints||[]).join('\n');
    for(const clause of ['不混入续作','准确年龄、毛色与瞳色','不得借插画或改编补写','角色台词保留英文原文','推测或寓意'])assert.ok(limits.includes(clause),'author restriction missing from Peter: '+clause);
    assert.ok(constraints.includes('The Tale of Peter Rabbit'));
    const audit=await reviews.get(root,pending.id);assert.equal(audit.state,'committed');await write('analysis-committed.json',audit);
    await write('formal-import.json',{run,cards,world,timeline,chapterFiles,chapters,outline,style,paragraphsChecked});
    await shot('formal-import-readback');console.log('TEST_PASS peter-rabbit-complete-ui-native-six-domains-review-create-readback');console.log('TEST_SUMMARY 1/1 passed, 0 failed');return {failed:0};
  } catch(error){await write('peter-rabbit-failure.json',{error:error.stack,run});throw error;}
  finally{dialog.showOpenDialog=picker;}
};
