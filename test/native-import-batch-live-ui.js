'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
module.exports = async function ({ win, ui, shot, out, service, evidence }) {
  const dir = process.env.MANA_IMPORT_BATCH_DIR;
  assert.ok(dir.includes('mana-import-enrichment-live-ui-') && dir.endsWith('/real-novel-projects/alice-import'));
  const novels = require('../src/main/store/novels'), data = require('../src/main/store/novelData');
  const reviews = require('../src/main/import/reviewStore');
  const selected = ['alice', 'white_rabbit', 'cheshire_cat'];
  const entry = await novels.importExistingNovel(dir);
  await novels.openNovel(entry.id);
  await require('../src/main/store/appConfig').save({ lastNovelId: entry.id });
  win.setSize(1440,960); win.webContents.setAudioMuted(true); assert.equal(win.isVisible(),false);
  await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
  await ui(`await wait(()=>document.querySelector('[data-testid="codex-status"]')?.innerText.includes('deepseek-flash'),'official DeepSeek ready',120000);const b=await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'card entry');b.click();await wait(()=>document.querySelector('[data-resource-id="white_rabbit"]'),'actual card node');`);
  const cancelling=process.env.MANA_IMPORT_BATCH_CANCEL==='1';
  const resuming=process.env.MANA_IMPORT_BATCH_RESUME==='1'||cancelling;let cards,before;
  if(resuming){const baseline=JSON.parse(await fs.readFile(path.join(out,'before-complete-bytes.json'),'utf8'));assert.equal(baseline.dir,dir);cards=baseline.cards;before=baseline.files;assert.equal(cards.length,37);}else {
  const originalCards = await data.listCharacters(dir); assert.equal(originalCards.length,37);
  for (const id of ['white_rabbit','cheshire_cat']) {
    const original = originalCards.find(card=>card.id===id); assert.ok(original?.sourceWork);
    await ui(`const card=await wait(()=>document.querySelector('[data-resource-id="${id}"]'),'actual ${id} card');card.scrollIntoView({block:'center'});card.querySelector('button[title="编辑角色卡"]').click();await wait(()=>document.querySelector('[role="dialog"] input[name="character-origin"]'),'origin editor');[...document.querySelectorAll('[role="dialog"] label')].find(e=>e.textContent.trim()==='二创角色').click();await click('保存角色卡');await wait(()=>!document.querySelector('[role="dialog"]'),'origin persisted');`);
    const saved = await data.readCharacter(dir,id); assert.equal(saved.isOriginal,false);
    for (const [key,value] of Object.entries(original)) if (!['isOriginal','updatedAt'].includes(key)) assert.deepEqual(saved[key],value,'classification preserves '+key);
  }
  cards = await data.listCharacters(dir);
  for (const id of selected) assert.equal(cards.find(card=>card.id===id).isOriginal,false);
  await fs.writeFile(path.join(out,'ui-provenance-edits.json'),JSON.stringify({before:originalCards.filter(card=>selected.includes(card.id)),after:cards.filter(card=>selected.includes(card.id))},null,2));
  before = {};
  async function snapshot(relative) {
    let entries; try { entries=await fs.readdir(path.join(dir,relative),{withFileTypes:true}); } catch(error) { if(error.code==='ENOENT')return; throw error; }
    for(const item of entries) {
      const rel=path.join(relative,item.name);
      if(item.isDirectory()) await snapshot(rel);
      else { const bytes=await fs.readFile(path.join(dir,rel));before[rel]={base64:bytes.toString('base64'),sha256:crypto.createHash('sha256').update(bytes).digest('hex')}; }
    }
  }
  for(const relative of ['characters','world','chapters','timeline','memories','factions','outlines','style','summaries','sources','assets'])await snapshot(relative);
  const novelBytes=await fs.readFile(path.join(dir,'novel.json'));before['novel.json']={base64:novelBytes.toString('base64'),sha256:crypto.createHash('sha256').update(novelBytes).digest('hex')};
  await fs.writeFile(path.join(out,'before-complete-bytes.json'),JSON.stringify({dir,cards,files:before},null,2));
  }
  const calls=resuming?JSON.parse(await fs.readFile(path.join(out,'batch-model-activity.json'),'utf8')):[];let injected=resuming?calls.filter(call=>call.controlledFailure).length:0;
  let originalRun;
  if(resuming){
    const originalFile=path.join(out,'batch-original-run-result.json');
    try{await fs.copyFile(path.join(out,'result.json'),originalFile,require('node:fs').constants.COPYFILE_EXCL);}catch(error){if(!['EEXIST','ENOENT'].includes(error.code))throw error;}
    try{originalRun=JSON.parse(await fs.readFile(originalFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;evidence.interruptedBeforeResult=true;}
    if(!originalRun?.threadSafety?.length){try{const recorded=JSON.parse(await fs.readFile(path.join(out,'research-thread-safety.json'),'utf8'));assert.equal(recorded.source,'actual-runtime-thread-observation');originalRun={threadSafety:recorded.threadSafety};}catch(error){if(error.code!=='ENOENT')throw error;if(!cancelling)throw new Error('successful resume requires actual persisted research thread evidence');}}
    if(originalRun?.threadSafety)evidence.originalResearchThreadSafety=originalRun.threadSafety;evidence.resumedReviewWithoutModel=true;
  }
  const oldEvidenceBytes={},oldReviewIds=new Set();let oldQuotesChecked=0;
  const rememberBytes=async relative=>{const bytes=await fs.readFile(path.join(dir,relative));oldEvidenceBytes[relative]=bytes.toString('base64');return bytes;};
  function collectReviews(value){if(!value||typeof value!=='object')return;if(value._factReviewId)oldReviewIds.add(value._factReviewId);for(const id of value._factReviewHistory||[])oldReviewIds.add(id);for(const child of Object.values(value))if(child&&typeof child==='object')collectReviews(child);}
  for(const [relative,file]of Object.entries(before))if(/\.jsonl?$/u.test(relative)){const text=Buffer.from(file.base64,'base64').toString('utf8');for(const value of relative.endsWith('.jsonl')?text.split('\n').filter(Boolean).map(line=>JSON.parse(line)):[JSON.parse(text)])collectReviews(value);}
  for(const id of oldReviewIds){
    await rememberBytes('.mana/reviews/'+id+'.json');const ledger=await reviews.get(dir,id);assert.equal(ledger.state,'committed');assert.equal(ledger.root,dir);
    if(ledger.kind==='analysis')for(const field of ledger.fields)for(const candidate of field.candidates){const sources=(candidate.sources||[]).filter(source=>Array.isArray(source?.citations));assert.ok(sources.length,'old analysis source remains accessible');for(const source of sources){assert.equal(source.quoteExists,true);const text=(await rememberBytes(source.sourceFile)).toString('utf8');for(const citation of source.citations){assert.equal(citation.quoteExists,true);assert.ok(citation.quote&&Number.isInteger(citation.sourceStart));assert.equal(text.slice(citation.sourceStart,citation.sourceStart+citation.quote.length),citation.quote);oldQuotesChecked++;}}}
    if(ledger.kind==='enrichment')for(const candidate of ledger.candidates.filter(candidate=>candidate._proposedFacts)){
      const original=ledger.plan.changes.map(change=>change.before&&JSON.parse(change.before)).find(card=>card?.id===candidate.id);assert.ok(original);const originals=require('../src/main/import/nativeEvidenceReview').authorTexts(original),blocks=candidate._enrichmentEvidence.webEvidence.blocks;
      for(const facts of Object.values(candidate._proposedFacts))for(const fact of facts)for(const source of fact.sources||[]){assert.equal(source.quoteExists,true);assert.ok(source.source==='existing-character'?originals.some(text=>text.includes(source.quote)):blocks.some(block=>block.url===source.url&&block.text.includes(source.quote)));oldQuotesChecked++;}
    }
  }
  assert.ok(oldQuotesChecked,'all old citations remain verifiable');await fs.writeFile(path.join(out,'batch-old-evidence-bytes.json'),JSON.stringify({files:oldEvidenceBytes,reviewIds:[...oldReviewIds],quotesChecked:oldQuotesChecked},null,2));
  const runOneShot=service.runOneShot.bind(service);
  service.runOneShot=async request=>{
    if(resuming)throw new Error('batch review resume forbids all model calls');
    if(!request.webSearch)return runOneShot(request);
    const match=String(request.text).match(/既有角色资料及作者限制：(.*)\n/u);
    const card=match?JSON.parse(match[1]):null;assert.ok(card && selected.includes(card.id),'identify exact original card id');
    const route=request.route;assert.equal(route.connection.kind,'api');assert.equal(new URL(route.connection.baseUrl).origin,'https://api.deepseek.com');assert.equal(route.model.id,'deepseek-flash');assert.equal(route.reasoningEffort,'max');
    const record={characterId:card.id,modelId:route.model.id,kind:route.connection.kind,baseUrl:route.connection.baseUrl,reasoningEffort:route.reasoningEffort,startedAt:new Date().toISOString()};calls.push(record);
    try {
      if(card.id==='white_rabbit' && injected++===0){record.controlledFailure=true;const error=new Error('受控验收故障：white_rabbit 原生联网研究返回 HTTP 503');error.status=503;error.code='TEST_CONTROLLED_RESEARCH_503';throw error;}
      const result=await runOneShot(request);record.ok=true;return result;
    } catch(error){record.error={message:error.message,status:error.status,code:error.code};throw error;}
    finally {record.finishedAt=new Date().toISOString();record.activity=request.researchTools?.activity;record.webEvidence=request.researchTools?.evidence();await fs.writeFile(path.join(out,'batch-model-activity.json'),JSON.stringify(calls,null,2));}
  };
  try {
    if(resuming){await ui(`await click('联网补全人设');await wait(()=>document.querySelector('[data-testid="fact-review"] select'),'persisted actual review restored',120000);`);}else {
    await ui(`await click('联网补全人设');await wait(()=>document.querySelector('[data-testid="character-enrichment"] input[type="checkbox"]'),'batch selector');await click('取消全选');const names=${JSON.stringify(selected.map(id=>cards.find(card=>card.id===id).name))};const panel=document.querySelector('[data-testid="character-enrichment"]');for(const name of names){const box=[...panel.querySelectorAll('input[type="checkbox"]')].find(e=>e.parentElement.querySelector('span.flex-1')?.textContent.trim()===name);if(!box||box.disabled)throw new Error('missing eligible '+name);box.click();}await sleep(250);if(panel.querySelectorAll('input[type="checkbox"]:checked').length!==3)throw new Error('exactly three required');`);
    await shot('batch-three-selected');
    await ui(`await click('启动联网补全');await wait(()=>document.querySelector('[data-testid="fact-review"] select')||document.body.innerText.includes('启动失败:'),'batch actual research',2400000);if(!document.querySelector('[data-testid="fact-review"]'))throw new Error(document.body.innerText.slice(-2400));`);
    }
    const review=(await reviews.list(dir)).find(item=>item.kind==='enrichment');assert.ok(review);
    assert.equal(review.root,dir,'exact original review owner');
    assert.deepEqual(review.candidates.map(card=>card.id).sort(),selected.slice().sort());
    assert.equal(review.candidates.find(card=>card.id==='white_rabbit')._enrichmentStatus,'failed');
    assert.ok(review.fields.every(field=>field.group!=='white_rabbit'),'failed card has no proposed save');
    assert.equal(calls.length,3);assert.equal(injected,1);assert.equal(calls.filter(call=>call.ok).length,2);
    if(!resuming)await fs.writeFile(path.join(out,'research-thread-safety.json'),JSON.stringify({source:'actual-runtime-thread-observation',recordedAt:new Date().toISOString(),threadSafety:evidence.threadSafety},null,2));
    const panelText=await ui(`return document.querySelector('[data-testid="character-enrichment"]').innerText;`);
    await fs.writeFile(path.join(out,'batch-completion-visible-text.txt'),panelText);
    assert.ok(panelText.includes('受控验收故障') && panelText.includes('503'),'failure visible without interrupting batch');
    if(resuming)await ui(`await wait(()=>document.querySelector('[data-testid="enrichment-review-failure"]')?.innerText.includes('503'),'persistent failure visible in actual review');`);
    for(const [rel,file] of Object.entries(before))assert.equal((await fs.readFile(path.join(dir,rel))).toString('base64'),file.base64,'no pre-review formal write '+rel);
    if(cancelling){
      await shot('batch-invalid-candidate-before-cancel');
      await ui(`await click('拒绝本次变更');await wait(()=>!document.querySelector('[data-testid="fact-review"]'),'entire invalid review cancelled');`);
      const cancelled=await reviews.get(dir,review.id);assert.equal(cancelled.state,'cancelled');assert.equal(evidence.threadSafety.length,0,'cancelling cannot create model threads');
      for(const [relative,file]of Object.entries(before))assert.equal((await fs.readFile(path.join(dir,relative))).toString('base64'),file.base64,'cancel keeps original formal bytes '+relative);
      for(const [relative,bytes]of Object.entries(oldEvidenceBytes))assert.equal((await fs.readFile(path.join(dir,relative))).toString('base64'),bytes,'cancel keeps old review/source bytes '+relative);
      await ui(`const card=await wait(()=>document.querySelector('[data-resource-id="cheshire_cat"]'),'original actual Cheshire card');card.scrollIntoView({block:'start'});await sleep(250);`);await shot('batch-invalid-candidate-cancelled-original');
      const result={reviewId:review.id,state:cancelled.state,candidateAcceptancePassed:false,disposition:'invalid candidate review discarded; no facts accepted',modelCalls:0,interruptedBeforeResult:!!evidence.interruptedBeforeResult,originalFormalBytesPreserved:true,oldQuotesChecked,oldReviewIds:[...oldReviewIds],priorResearch:calls,cancelledReview:cancelled};
      await fs.writeFile(path.join(out,'cancelled-review.json'),JSON.stringify(result,null,2));evidence.cases.push({name:'invalid-batch-candidate-review-cancelled',ok:true,candidateAcceptancePassed:false,reviewId:review.id});
      console.log('TEST_PASS invalid-batch-review-cancelled-original-bytes-preserved');console.log('TEST_PROGRESS candidate-fact-acceptance-failed-entire-review-discarded');console.log('TEST_SUMMARY cancellation verified; candidate fact acceptance NOT passed');return {failed:0};
    }
    const { authorTexts }=require('../src/main/import/nativeEvidenceReview');
    let quotesChecked=0;
    for(const candidate of review.candidates.filter(card=>card.id!=='white_rabbit')){
      const web=candidate._enrichmentEvidence,original=cards.find(card=>card.id===candidate.id);
      assert.ok(web.webEvidence.blocks.length && web.searchActivity.length && web.evidenceReview.rounds.length>=2);
      assert.equal(web.routing.sphere,'western-en');assert.equal(web.routing.searchLanguage,'en-US');
      for(const page of web.pages){assert.ok(web.webEvidence.blocks.some(block=>block.url===page.url && block.text.includes(page.identityAssessment.quote)),'identity quote hits fetched page');for(const alias of page.aliasCandidates||[])assert.ok(web.webEvidence.blocks.some(block=>block.url===page.url && block.text.includes(alias.evidence.quote)),'alias quote hits fetched page');}
      for(const facts of Object.values(candidate._proposedFacts))for(const fact of facts)for(const source of fact.sources||[]){assert.equal(source.quoteExists,true);assert.ok(source.quote);if(source.source==='existing-character')assert.ok(authorTexts(original).some(text=>text.includes(source.quote)));else assert.ok(web.webEvidence.blocks.some(block=>block.url===source.url && block.text.includes(source.quote)));quotesChecked++;}
      for(const correction of web.corrections||[]){
        assert.equal(correction.previousValue,original[correction.field],'correction references the full actual original field');assert.ok(correction.value&&correction.value!==correction.previousValue);
        const proposal=candidate._proposedFacts[correction.field];assert.equal(proposal.length,1);assert.equal(proposal[0].operation,'replace');assert.equal(proposal[0].previousValue,correction.previousValue);assert.equal(proposal[0].value,correction.value);assert.ok(proposal[0].sources.length);
        for(const citation of correction.evidence){const source=proposal[0].sources.find(source=>source.quote===citation.quote&&(citation.sourceId==='existing'?source.source==='existing-character':source.sourceId===citation.sourceId));assert.ok(source,'all correction citations reach reviewed field sources');assert.equal(source.quoteExists,true);}
      }

    }
    assert.ok(quotesChecked);assert.ok(review.fields.length && review.fields.every(field=>field.candidates.length===1),'all facts reviewable without manual repair');
    await fs.writeFile(path.join(out,'review-pending.json'),JSON.stringify(review,null,2));
    await ui(`await wait(()=>document.querySelectorAll('[data-testid="fact-review"] select').length===${review.fields.length},'all actual fields');`);
    await shot('batch-review-pending');
    console.log('TEST_PROGRESS real-batch-review-ready-awaiting-decisions '+review.id);
    const decisionsFile=path.join(out,`review-decisions-${review.id}.json`);let choices;const started=Date.now();
    while(!choices && Date.now()-started<2400000){try{choices=JSON.parse(await fs.readFile(decisionsFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}if(!choices)await sleep(500);}
    assert.ok(choices,'actual review decision file required');
    for(const field of review.fields)assert.equal(choices[field.id],0,'cannot reject or manually repair candidate '+field.id);
    await require('./native-import-live-flow').approveReview(review,'batch-enrichment',{ui,shot,out});
    const committed=await reviews.get(dir,review.id);assert.equal(committed.state,'committed');assert.ok(committed.fields.every(field=>committed.decisions[field.id]===0));
    for(const [rel,file] of Object.entries(before))if(!['characters/alice.json','characters/cheshire_cat.json'].includes(rel))assert.equal((await fs.readFile(path.join(dir,rel))).toString('base64'),file.base64,'untouched bytes '+rel);
    for(const id of ['alice','cheshire_cat']){
      const initial=cards.find(card=>card.id===id),saved=await data.readCharacter(dir,id),candidate=review.candidates.find(card=>card.id===id);assert.equal(saved._enrichmentStatus,'reviewed');
      for(const [field,proposals]of Object.entries(candidate._proposedFacts||{}))if(proposals[0]?.operation==='replace'){assert.equal(proposals[0].previousValue,initial[field]);assert.equal(saved[field],proposals[0].value,'explicit evidence-backed correction saved to its actual field');}
      if(!candidate._proposedFacts.background?.some(proposal=>proposal.operation==='replace'))assert.ok(saved.background.includes(initial.background),'uncorrected old background retained');
      for(const [key,value] of Object.entries(initial))if(key.startsWith('_') && !key.startsWith('_enrichment') && !['_factReviewId','_proposedFacts'].includes(key))assert.deepEqual(saved[key],value,'preserve old evidence '+key);
      for(const field of review.fields.filter(field=>field.group===id && !field.identity))assert.deepEqual(field.keys.reduce((value,key)=>value?.[key],saved),field.candidates[0].value,'accepted field readback');
      const bytes=await fs.readFile(path.join(dir,'characters',id+'.json'));const hash=crypto.createHash('sha256').update(bytes).digest('hex');assert.ok(committed.receipt.resources.some(resource=>resource.path==='characters/'+id+'.json' && resource.afterHash===hash));
      await ui(`const card=await wait(()=>document.querySelector('[data-resource-id="${id}"]'),'saved actual card');card.scrollIntoView({block:'start'});await sleep(250);`);await shot('batch-saved-'+id);
    }
    const researchThreads=resuming?originalRun.threadSafety:evidence.threadSafety;assert.ok(researchThreads?.length && researchThreads.every(thread=>thread.includeMcp===false && thread.disableAgents===true));
    if(resuming)assert.equal(evidence.threadSafety.length,0,'resume cannot create model threads');
    for(const [relative,bytes]of Object.entries(oldEvidenceBytes))assert.equal((await fs.readFile(path.join(dir,relative))).toString('base64'),bytes,'old source/review bytes remain unchanged '+relative);
    const result={oldQuotesChecked,oldReviewIds:[...oldReviewIds],selected,failed:'white_rabbit',calls,quotesChecked,resumedReviewWithoutModel:resuming,resumeModelThreads:evidence.threadSafety.length,reviewId:review.id,receipt:committed.receipt,formalBytesPreserved:true,cards:await data.listCharacters(dir)};
    evidence.cases.push({name:'real-three-card-batch-one-controlled-503',ok:true,reviewId:review.id});
    await fs.writeFile(path.join(out,'batch-readback.json'),JSON.stringify(result,null,2));
    console.log('TEST_PASS real-batch-failure-isolation-review-save-readback');console.log('TEST_SUMMARY 1/1 passed, 0 failed');return {failed:0};
  } finally {service.runOneShot=runOneShot;}
};
