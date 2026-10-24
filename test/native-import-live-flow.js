'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
module.exports = async function({ ui, shot, out, service }) {
  if(process.env.MANA_NOVEL_IMPORT_CASE==='peter-rabbit')return require('./native-import-peter-rabbit-ui')({ui,shot,out,service});
  const parent = path.join(process.env.MANA_USER_DATA_ROOT, 'real-novel-projects');
  await fs.mkdir(parent, {recursive:true});
  const source = path.resolve('artifacts/data-import-safety-audit/native-import-2026-10-21/alice-import.md');
  const {dialog} = require('electron'), picker = dialog.showOpenDialog;
  dialog.showOpenDialog = async (...args) => ({canceled:false,filePaths:[args.some(arg=>arg?.properties?.includes('openDirectory')) ? parent : source]});
  const saga = new (require('../src/main/import/importSaga').ImportSagaService)();
  const reviews = require('../src/main/import/reviewStore');
  const data = require('../src/main/store/novelData');
  const approve = (review, label) => approveReview(review, label, {ui, shot, out});
  try {
    if (process.env.MANA_IMPORT_RESUME_RUN) {
      await ui(`await click('小说');await click('导入外部小说文件');const restore=await wait(()=>document.querySelector('[data-testid="import-restore-${process.env.MANA_IMPORT_RESUME_RUN}"]'),'saved import');restore.click();await wait(()=>document.querySelector('[data-import-state="analyzing"]')||document.querySelector('[data-testid="fact-review"]'),'resumed analysis',120000);await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]'),'native analysis',3900000);`);
    } else await ui(`await click('小说');await click('导入外部小说文件');await click('点击选择文件');await click('解析文件');await wait(()=>document.body.innerText.includes('解析完成：共'),'parsed');await click('下一步');await click('选择父目录');await click('开始导入并分析');await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]'),'native analysis',3900000);`);
    let run=await saga.get(process.env.MANA_IMPORT_RESUME_RUN || (await saga.store._list()).find(r=>r.sourceFiles.includes(source))?.runId);
    console.log('TEST_IMPORT_RESUME_STATE '+JSON.stringify({state:run.state,domains:run.analysisResult?.domains}));
    if (['review','analyzing','interrupted','failed'].includes(run?.state) && run.analysisResult?.domains?.some(d=>d.status!=='complete')) {
      await ui(`await click('重试未完成的分析');await wait(()=>document.querySelector('[data-import-state="analyzing"]'),'retry started');await wait(()=>document.querySelector('[data-testid="fact-review"]')||document.querySelector('[data-import-state="failed"]')||document.querySelector('[data-import-state="interrupted"]'),'native retry',3900000);`);
      run=await saga.get(run.runId);
    }
    assert.ok(run); assert.equal(run.state,'review',run.error?.message);
    const root=path.join(saga.stagingRoot,run.importId);
    for(const name of ['analysis-results.json','analysis-progress.json','analysis-summary.json']) await fs.copyFile(path.join(root,'.mana',name),path.join(out,name));
    assert.ok(run.analysisResult.domains.every(d=>d.status==='complete'),JSON.stringify(run.analysisResult.domains));
    const pending=(await reviews.list(root))[0];assert.ok(pending);
    await approve(pending,'analysis');
    await ui(`await click('审阅后创建项目');await wait(()=>document.querySelector('[data-import-state="completed"]')&&document.body.innerText.includes('导入成功'),'promoted');await wait(()=>button('完成')&&!button('完成').disabled,'opened');`);
    run=await saga.get(run.runId);assert.equal(run.state,'completed');assert.ok(run.result.receipt);
    await shot('import-completed');await ui(`await click('完成');`);
    const cards=await data.listCharacters(run.result.dir), world=await data.readWorld(run.result.dir);
    const timeline=await data.listTimeline(run.result.dir);
    await fs.writeFile(path.join(out,'formal-import.json'),JSON.stringify({run,cards,world,timeline},null,2));
    const alice=cards.filter(c=>c.name==='Alice'||c.name==='爱丽丝');assert.equal(alice.length,1,'one Alice across all chunks');
    assert.ok(cards.some(c=>/White Rabbit|白兔/.test(c.name)));
    assert.ok(cards.some(c=>/Queen of Hearts|红心王后|红桃王后/.test(c.name)));
    assert.ok(world.lore.length);assert.ok(timeline.length);
    const chapterFiles=await data.listChapters(run.result.dir);
    const chapters=await Promise.all(chapterFiles.map(f=>data.readChapter(run.result.dir,f.name)));
    assert.ok(chapters.join('').includes('Oh, I’ve had such a curious dream!'));
    let initial=await data.readCharacter(run.result.dir,alice[0].id);
    const limits=initial._importAuthorConstraints?.join('\n') || '';
    for(const clause of ['不混入《镜中奇遇》','迪士尼动画或电影设定','准确年龄、发色和瞳色','不得借改编形象补写','角色台词保留英文原文','梦境叙述范围']) assert.ok(limits.includes(clause),'author limit lost: '+clause);
    console.log('TEST_PASS full-public-domain-novel-native-analysis-creation-readback');
    await enrichImportedCharacter({ui, shot, out, dir:run.result.dir, initial});
    console.log('TEST_SUMMARY 2/2 passed, 0 failed');
    return {failed:0};
  } finally { dialog.showOpenDialog=picker; }
};

async function approveReview(review, label, {ui, shot, out}) {
  const reviews = require('../src/main/import/reviewStore');
    await fs.writeFile(path.join(out,label+'-pending.json'),JSON.stringify({...review,root:'[isolated]'},null,2));
    await ui(`await wait(()=>document.querySelectorAll('[data-testid="fact-review"] select').length===${review.fields.length},'review fields visible');`);
    await shot(label+'-pending');
    for(const field of review.fields) {
      assert.equal(field.candidates.length,1,'native result must not require manual candidate repair: '+field.label);
      if (review.decisions[field.id] === 0) continue;
      await ui(`const find=()=>[...document.querySelectorAll('[data-testid="fact-review"] select')].find(s=>s.getAttribute('data-review-field-id')===${JSON.stringify(field.id)});const s=await wait(find,'field');await wait(()=>!s.disabled,'ready');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'0');s.dispatchEvent(new Event('change',{bubbles:true}));await sleep(160);await wait(()=>{const current=find();return current&&!current.disabled&&current.value==='0'},'saved');`);
    }
    const persisted=await reviews.get(review.root,review.id);
    assert.ok(persisted.fields.every(field=>persisted.decisions[field.id]===0),'all unique field decisions must be durable');
    await ui(`await wait(()=>button('确认并保存已审阅内容')&&!button('确认并保存已审阅内容').disabled,'all decisions visible');`);
    await ui(`await click('确认并保存已审阅内容');await wait(()=>!document.querySelector('[data-testid="fact-review"]'),'review saved');`);
  }

async function enrichImportedCharacter({ui, shot, out, dir, initial}) {
  const data = require('../src/main/store/novelData');
  const reviews = require('../src/main/import/reviewStore');
  const approve = (review, label) => approveReview(review, label, {ui, shot, out});
    await ui(`const open=await wait(()=>[...document.querySelectorAll('button[title="在编辑器中打开角色卡"]')].find(b=>b.closest('[class]')?.parentElement?.textContent.includes(${JSON.stringify(initial.name)}))||document.querySelector('button[title="在编辑器中打开角色卡"]'),'character');open.click();`);
    await ui(`await wait(()=>document.querySelector('[data-resource-id="${initial.id}"]'),'saved character visible');`);
    await shot('imported-character');
    // Normal author provenance selection enables supplementation; no generated fact is repaired here.
    await ui(`const card=await wait(()=>document.querySelector('[data-resource-id="${initial.id}"]'),'Alice card');card.querySelector('button[title="编辑角色卡"]').click();await wait(()=>document.querySelector('[role="dialog"] input[name="character-origin"]'),'origin editor');[...document.querySelectorAll('[role="dialog"] label')].find(e=>e.textContent.includes('二创角色')).click();await sleep(100);const work=[...document.querySelectorAll('[role="dialog"] label')].find(e=>e.textContent.includes('原作名称'));const input=work.querySelector('input');if(!input.value){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,"Alice's Adventures in Wonderland");input.dispatchEvent(new Event('input',{bubbles:true}));}await click('保存角色卡');await wait(()=>!document.querySelector('[role="dialog"]'),'provenance saved');`);
    const classified=await data.readCharacter(dir,initial.id);
    for(const [key,value] of Object.entries(initial))if(!['isOriginal','sourceWork','updatedAt'].includes(key))assert.deepEqual(classified[key],value,'classification cannot repair generated facts');
    initial=classified;
    await ui(`document.querySelector('[data-resource-id="${initial.id}"] button[title="联网补全该角色"]').click();`);
    await shot('enrichment-selection');
    await ui(`await click('启动联网补全');await wait(()=>document.querySelector('[data-testid="fact-review"] select')||document.body.innerText.includes('启动失败:'),'real web research',1200000);`);
    const web=(await reviews.list(dir)).find(r=>r.kind==='enrichment');assert.ok(web);
    await approve(web,'enrichment');
    const saved=await data.readCharacter(dir,initial.id);
    assert.deepEqual(saved._importAuthorConstraints,initial._importAuthorConstraints);
    const target=web.candidates.find(c=>c.id===initial.id);
    if (target._enrichmentSource.startsWith('codex-native-')) {
      assert.equal(target._enrichmentEvidence.routing.sphere,'western-en');
      assert.ok(target._enrichmentEvidence.webEvidence.blocks.length);
    } else {
      assert.ok(target._enrichmentSource.startsWith('sphere=western-en '),'actual application search route');
      assert.ok(target._enrichmentEvidence.pages.some(page=>page.url && page.text && page.identityAssessment?.status==='supported'),'actual fetched source and native model identity assessment');
    }
    assert.ok(saved.background.includes(initial.background));
    const audit=await reviews.get(dir,web.id);assert.equal(audit.state,'committed');
    await fs.writeFile(path.join(out,'enrichment-readback.json'),JSON.stringify({initial,saved,audit},null,2));
    await shot('enrichment-saved');
    console.log('TEST_PASS imported-character-real-web-enrichment-readback');

  return saved;
}
module.exports.enrichImportedCharacter = enrichImportedCharacter;

module.exports.approveReview = approveReview;
