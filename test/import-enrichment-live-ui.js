'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function runImportEnrichmentLiveUi(win) {
  const out = path.resolve(process.env.MANA_IMPORT_LIVE_UI_OUT || 'artifacts/data-import-safety-audit/closure-2026-10-20/live-ui');
  await fs.mkdir(out, { recursive: true });
  const fixture = process.env.MANA_IMPORT_LIVE_CASE === 'tanjiro' ? {
    sphere: 'east-asian-jp', language: 'ja-JP',
    character: { id: 'live-tanjiro', name: '灶门炭治郎', isOriginal: false, sourceWork: '鬼灭之刃', appearance: '额头有伤痕，佩戴耳饰。', background: '作者限制：仅采用《鬼灭之刃》电视动画第一季范围内资料；不得补入后续动画、剧场版或漫画后续剧情。未核实内容保留未知。', authorNote: '不得新增恋爱关系；不得把善良改写成从不愤怒或从不战斗。既有信息、原始出处和版本限定必须保留。' },
  } : {
    sphere: 'western-en', language: 'en-US',
    character: { id: 'live-billy', name: '比利·布彻尔', isOriginal: false, sourceWork: '黑袍纠察队', background: '作者限制：仅采用电视剧版资料；不得混用漫画版经历。未核实事件保留未知。', authorNote: '不得新增未有来源的场景、动机或因果；原始出处与版本限定必须保留。' },
  };
  const characterRelative = `characters/${fixture.character.id}.json`;
  const runtime = require('../src/main/codex-runtime');
  const service = runtime.getCodexSessionService();
  assert.notEqual(process.env.MANA_NATIVE_DEEPSEEK,'0','this acceptance only permits the authorized DeepSeek API');
  let authorizedModel;
  let rejectResearch;
  const researchFailure = new Promise((_,reject)=>{ rejectResearch=reject; });
  researchFailure.catch(()=>{});
  const oneShot = service.runOneShot.bind(service);
  service.runOneShot = async request => {
    try { return await oneShot(request); } catch (error) {
      if (request.webSearch) { console.error('TEST_NATIVE_RESEARCH_ERROR '+error.stack); rejectResearch(error); }
      throw error;
    } finally {
      if (request.researchTools) await fs.writeFile(path.join(out,'native-research-activity.json'),JSON.stringify({activity:request.researchTools.activity,evidence:request.researchTools.evidence()},null,2));
    }
  };
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  if (process.env.MANA_STUDY_CODEX_BINARY) { const start = CodexProcessManager.prototype._start; CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY; return start.call(this); }; }
  const evidence = { at: new Date().toISOString(), runtimeOverride: !!process.env.MANA_STUDY_CODEX_BINARY, cases: [], errors: [] };
  win.webContents.on('console-message', (...args) => { const d = args.find((a) => a && typeof a === 'object' && typeof a.message === 'string'); if (d?.level === 'error' || args[1] === 3) evidence.errors.push(d?.message || args[2]); });
    evidence.threadSafety = [];
  const startThread = service._startThread.bind(service);
  service._startThread = (route, payload) => {
    {
      assert.equal(route.connection.kind, 'api', 'DeepSeek acceptance cannot use subscription');
      assert.equal(route.connection.baseUrl.replace(/\/$/u,''), 'https://api.deepseek.com');
      assert.equal(route.model.id, authorizedModel, 'only the existing authorized DeepSeek model');
      assert.equal(route.reasoningEffort, 'max');
    }
    evidence.threadSafety.push({ includeMcp: payload.includeMcp, disableAgents: payload.disableAgents });
    return startThread(route, payload); // Observe, without changing runtime input.
  };
  const save = () => fs.writeFile(path.join(out, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
  const shot = async (name) => { const file = path.join(out, name + '.png'); await fs.writeFile(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); console.log('TEST_SCREENSHOT ' + file); };
  async function ui(code) {
    return Promise.race([researchFailure,win.webContents.executeJavaScript(`(async()=>{const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));const visible=e=>e&&e.getBoundingClientRect().width>0; const button=t=>[...document.querySelectorAll('button')].find(b=>visible(b)&&b.textContent.includes(t));const wait=async(fn,label,ms=30000)=>{const start=Date.now();while(Date.now()-start<ms){const r=fn();if(r)return r;await sleep(150);}throw new Error(label);};const click=async(t)=>{const b=await wait(()=>button(t),'missing button '+t);if(b.disabled)throw new Error('disabled '+t);b.click();await sleep(200);};${code}})()`, true)]);
  }
  try {
    if (process.env.MANA_CHARACTER_READBACK_FILE) {
      service.runOneShot = async () => { throw new Error('readback cannot call a model'); };
      const chat = JSON.parse(await fs.readFile(process.env.MANA_CHARACTER_READBACK_FILE, 'utf8'));
      const expected = chat.rounds.at(-1).after;
      const dir = process.env.MANA_CHARACTER_CHAT_RESUME;
      assert.ok(dir?.includes('mana-import-enrichment-live-ui-') && expected);
      const data = require('../src/main/store/novelData');
      const saved = await data.readCharacter(dir, expected.id);
      assert.deepEqual(saved, expected);
      const review = await require('../src/main/import/reviewStore').get(dir, saved._factReviewId);
      assert.equal(path.resolve(dir), path.resolve(review.root));
      assert.equal(review.state, 'committed');
      const novels = require('../src/main/store/novels');
      const entry = await novels.importExistingNovel(dir);
      await novels.openNovel(entry.id);
      await require('../src/main/store/appConfig').save({lastNovelId:entry.id});
      win.setSize(1440,960); win.webContents.setAudioMuted(true); assert.equal(win.isVisible(),false);
      await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
      await ui(`const open=await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'card entry');open.click();await wait(()=>document.querySelector(${JSON.stringify(`[data-resource-id="${saved.id}"] [data-character-field="appearance"] p`)})?.innerText===${JSON.stringify(saved.appearance)},'actual saved card loaded');`);
      await shot('saved-character-readback');
      evidence.cases.push({name:'saved-character-ui-readback',ok:true,modelCalls:0,reviewId:review.id});
      console.log('TEST_PASS saved-character-ui-readback'); console.log('TEST_SUMMARY 1/1 passed, 0 failed');
      return {failed:0};
    }
    if (process.env.MANA_PETER_POST_DIR) {
      const peterPost=require('./native-peter-post-ui');await peterPost.guardedOwner();
      const route=await require('../src/main/modelConfig').activeRoute();authorizedModel='deepseek-flash';
      assert.equal(route.connection.kind,'api');assert.equal(route.connection.baseUrl.replace(/\/$/u,''),'https://api.deepseek.com');assert.equal(route.model.id,authorizedModel);assert.equal(route.reasoningEffort,'max');
      evidence.authorizedConnection={kind:'api',baseUrl:route.connection.baseUrl,modelId:authorizedModel,reasoningEffort:'max',subscriptionAllowed:false};
      return await peterPost({win,ui,shot,out,service});
    }
    if (process.env.MANA_IMPORT_POST_DIR) {
      const dir = process.env.MANA_IMPORT_POST_DIR;
      const meta = JSON.parse(await fs.readFile(path.join(dir,'world/meta.json'),'utf8'));
      const ledger = JSON.parse(await fs.readFile(path.join(dir,'.mana/reviews',meta._factReviewId+'.json'),'utf8'));
      assert.equal(path.resolve(dir),path.resolve(ledger.root),'resume with the exact original import review owner before any model calls');
    }
    if ((process.env.MANA_EXISTING_SCAN_DIR || process.env.MANA_IMPORT_BATCH_DIR) && process.env.MANA_IMPORT_RESUME_USER_DATA) {
      const route=await require('../src/main/modelConfig').activeRoute();authorizedModel='deepseek-flash';
      assert.equal(route.connection.kind,'api');assert.equal(route.connection.baseUrl.replace(/\/$/u,''),'https://api.deepseek.com');assert.equal(route.model.id,authorizedModel);assert.equal(route.reasoningEffort,'max');
      evidence.authorizedConnection={kind:'api',baseUrl:route.connection.baseUrl,modelId:authorizedModel,reasoningEffort:'max',subscriptionAllowed:false,reusedVerifiedSelection:true};
    } else {
      process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT ||= path.join(os.homedir(), 'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
      const sourceConfig = JSON.parse(await fs.readFile(path.join(process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT,'model-config.json'),'utf8'));
      const connection = sourceConfig.connections.find(c => c.kind === 'api' && c.baseUrl === 'https://api.deepseek.com' && c.models.some(m=>m.id==='deepseek-flash'));
      assert.ok(connection, 'use the actual existing DeepSeek connection');
      authorizedModel = 'deepseek-flash';
      const declared = connection.models.find(m=>m.id===authorizedModel); assert.ok(declared);
      const apiKey = await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();
      const model = require('../src/main/modelConfig');
      await model.saveCredential({id:'native-import-deepseek',apiKey});
      await model.saveConnection({id:'native-import-deepseek',name:connection.name,credentialId:'native-import-deepseek',kind:'api',baseUrl:connection.baseUrl,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:declared.id,name:declared.name,capabilities:declared.capabilities}]});
      const selected={connectionId:'native-import-deepseek',modelId:authorizedModel,reasoningEffort:'max'};
      for (const mode of ['responses','tools']) await service.verifyModel({...selected,mode});
      await model.setActive(selected);
      evidence.authorizedConnection={kind:'api',baseUrl:connection.baseUrl,modelId:authorizedModel,reasoningEffort:'max',subscriptionAllowed:false};
    }
    // Capability probes intentionally include a tool-enabled thread. They are
    // not the read-only research producer whose isolation is checked below.
    evidence.modelVerificationThreads = evidence.threadSafety;
    evidence.threadSafety = [];
    if (process.env.MANA_IMPORT_BATCH_DIR) return await require('./native-import-batch-live-ui')({ win, ui, shot, out, service, evidence });
    if (process.env.MANA_EXISTING_SCAN_DIR) return await require('./existing-scan-live-ui')({ win, ui, shot, out, service, evidence });
    if (process.env.MANA_IMPORT_POST_DIR) return await require('./native-import-post-ui')({ win, ui, shot, out, service });
    const modelConfig = require('../src/main/modelConfig');
    const novels = require('../src/main/store/novels'), data = require('../src/main/store/novelData');
    const config = require('../src/main/store/appConfig');
    let entry;
    const resumeDir = process.env.MANA_CHARACTER_CHAT_RESUME || (process.env.MANA_NOVEL_IMPORT === '1' && process.env.MANA_IMPORT_RESUME_USER_DATA ? path.join(process.env.MANA_USER_DATA_ROOT, 'live-enrichment-novel') : null);
    if (resumeDir) {
      assert.ok(resumeDir.includes('mana-import-enrichment-live-ui-'), 'resume only isolated live acceptance data');
      entry = await novels.importExistingNovel(resumeDir);
      evidence.resumedRealEnrichment = true;
    } else {
      entry = await novels.createNovel({ title: '真实搜索与审阅隔离验收', dir: path.join(process.env.MANA_USER_DATA_ROOT, 'live-enrichment-novel') });
    await data.writeCharacter(entry.dir, fixture.character);
    await data.writeCharacter(entry.dir, { id: 'untouched', name: '保留角色', isOriginal: true, background: '不得修改' });
    await data.writeCharacterMemory(entry.dir, { characterId: fixture.character.id, summary: '作者记忆应保留' });
    await data.writeChapterWithMeta(entry.dir, 'chapter-001.md', '隔离小说正文应逐字保留。', {});
    }
    const initial = await data.readCharacter(entry.dir, fixture.character.id);
    const untouched = await data.readCharacter(entry.dir, 'untouched');
    const memory = await data.readCharacterMemory(entry.dir, fixture.character.id);
    const chapter = await data.readChapter(entry.dir, 'chapter-001.md');
    await novels.openNovel(entry.id);
    await config.save({ lastNovelId: entry.id });
    evidence.initialCharacter = initial;
    evidence.expectedRouting = { sphere: fixture.sphere, searchLanguage: fixture.language };
    evidence.configuration = { searchEngine: 'auto (product default)', originalNameProvided: false, sourceResultInjected: false, modelResponseInjected: false };
    console.log('TEST_PASS live-isolated-fixture-and-real-runtime-ready');
    win.setSize(1440, 960); win.webContents.setAudioMuted(true); assert.equal(win.isVisible(), false);
    await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await ui(`await wait(()=>document.querySelector('[title="在编辑器中打开角色卡"]'),'DeepSeek fixture project ready');await wait(()=>document.querySelector('[data-testid="codex-status"]')?.innerText.includes(${JSON.stringify(authorizedModel)}),'actual DeepSeek model visible',120000);`);

    if (resumeDir) await ui(`await wait(()=>document.querySelector('[title="在编辑器中打开角色卡"]'),'restored project ready');`);
    const route = await modelConfig.activeRoute(); evidence.model = route.model.id;
    evidence.normalActiveSelection = true; evidence.modelConfiguredThroughUi = false;
    await shot('model-active');
    if (process.env.MANA_NOVEL_IMPORT === '1') return await require('./native-import-live-flow')({ ui, shot, out, service });
    if (resumeDir) {
      const audit = await require('../src/main/import/reviewStore').get(entry.dir, initial._factReviewId);
      assert.equal(audit.state, 'committed');
      const bytes = await fs.readFile(path.join(entry.dir, characterRelative));
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      assert.ok(audit.receipt.resources.some(resource => resource.path === characterRelative && resource.afterHash === hash), 'resumed card must match real enrichment receipt');
      evidence.sourceReviewId = audit.id;
      evidence.chatAcceptance = await require('./character-fact-chat-live-flow')({ win, ui, shot, out, entry, data, service, before: initial });
      assert.deepEqual(await data.readCharacter(entry.dir, 'untouched'), untouched);
      assert.deepEqual(await data.readCharacterMemory(entry.dir, fixture.character.id), memory);
      assert.equal(await data.readChapter(entry.dir, 'chapter-001.md'), chapter);
      console.log('TEST_PASS real-enrichment-reopened-chat-reject-accept-readback');
      console.log('TEST_SUMMARY 1/1 passed, 0 failed');
      return { failed: 0 };
    }

    await Promise.race([researchFailure, ui(`const open=await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'character entry');open.click();await click('联网补全人设');await click('启动联网补全');await wait(()=>document.querySelector('[data-testid="fact-review"] select') || document.body.innerText.includes('启动失败:'),'real search/extraction review',1200000);if(!document.querySelector('[data-testid="fact-review"]'))throw new Error(document.body.innerText.slice(-1800));`)]);
    const reviews = require('../src/main/import/reviewStore');
    const review = (await reviews.list(entry.dir)).find((item) => item.kind === 'enrichment');
    assert.ok(review, 'real extraction must prepare persistent review');
    assert.deepEqual(await data.readCharacter(entry.dir, fixture.character.id), initial, 'no early formal save');
    const candidate = review.candidates.find((item) => item.id === fixture.character.id);
    const pages = candidate._enrichmentEvidence?.pages || [];
    assert.ok(pages.some((page) => page.identityAssessment?.status === 'supported'), 'identity requires actual model opinion from real fetched page');
    if (candidate._enrichmentSource.startsWith('codex-native-')) {
      if (process.env.MANA_REQUIRE_VERIFIED_EVIDENCE === '1') {
        assert.ok(candidate._enrichmentEvidence.webEvidence.blocks.length);
        assert.ok(candidate._enrichmentEvidence.evidenceReview.rounds.length >= 2);
        for (const field of Object.values(candidate._proposedFacts)) for (const item of field) for (const source of item.sources) assert.equal(source.quoteExists, true);
      }
      assert.ok(candidate._enrichmentEvidence.searchActivity.length, 'native search activity must actually occur');
      assert.equal(candidate._enrichmentEvidence.routing.sphere, fixture.sphere);
      assert.equal(candidate._enrichmentEvidence.routing.searchLanguage, fixture.language);
      assert.deepEqual(candidate._enrichmentEvidence.routing.preferredSources, require('../src/main/import/searchEngine').sourcePriority(fixture.sphere, candidate._enrichmentEvidence.routing.searchLanguage));
    } else assert.ok(pages.some((page) => page.aliasCandidates?.some((alias) => alias.evidence?.status === 'supported')), 'native alias must be discovered from real sources');
    await fs.writeFile(path.join(out, 'review-pending.json'), JSON.stringify({ ...review, root: '[isolated project]' }, null, 2) + '\n');
    await ui(`await wait(()=>document.querySelectorAll('[data-testid="fact-review"] select').length===${review.fields.length},'all review fields rendered');await sleep(300);`);
    if (process.env.MANA_REQUIRE_AUTO_ABILITY === '1') {
      assert.ok(candidate._enrichmentEvidence.sourceFacts?.some(fact => fact.value.includes('嗅')), 'named regression: automatically extracted smell ability');
      assert.ok(candidate._proposedFacts.background?.some(fact => fact.value.includes('嗅')), 'ability reaches review without chat supplementation');
    }
    await shot('review-pending');
    console.log('TEST_PROGRESS real-review-ready-awaiting-decisions');
    await ui(`for(const detail of document.querySelectorAll('[data-testid="fact-review"] details')) detail.open=true;`);
    const visibleReviewText = await ui(`return document.querySelector('[data-testid="fact-review"]').innerText;`);
    for (const field of review.fields) for (const candidate of field.candidates) for (const source of candidate.sources || []) {
      if (source.quote) assert.ok(visibleReviewText.includes(source.quote), 'quoted source is accessible in the user review UI');
    }
    await fs.writeFile(path.join(out, 'review-visible-text.txt'), visibleReviewText);
    // The agent inspects the real candidates, source and screenshot before
    // writing decisions. No fixture auto-accepts model claims.
    const decisionsFile = path.join(out, `review-decisions-${review.id}.json`); let choices;
    const start = Date.now();
    while (!choices && Date.now() - start < 1200000) { try { choices = JSON.parse(await fs.readFile(decisionsFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; } if (!choices) await sleep(400); }
    assert.ok(choices, 'review decision required after inspecting actual source');
    const accepted = [];
    for (const field of review.fields) {
      const choice = choices[field.id];
      if (process.env.MANA_REQUIRE_VERIFIED_EVIDENCE === '1') assert.notEqual(choice, 'reject', 'strict acceptance cannot discard a bad candidate manually');
      assert.ok(choice === 'reject' || Number.isInteger(choice) && field.candidates[choice], 'explicit decision for ' + field.id);
      if (!field.identity && choice !== 'reject') accepted.push({ keys: field.keys, value: field.candidates[choice].value });
      await ui(`const select=await wait(()=>[...document.querySelectorAll('[data-testid="fact-review"] select')].find(s=>s.getAttribute('aria-label')===${JSON.stringify(field.label)}),'field select');await wait(()=>!select.disabled,'field ready');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(String(choice))});select.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>!select.disabled,'decision saved');await sleep(180);`);
    }
    assert.ok(accepted.length > 0, 'confirm at least one real sourced field');
    await shot('review-decided');
    await ui(`await click('确认并保存已审阅内容');await wait(()=>!document.querySelector('[data-testid="fact-review"]'),'review commit');`);
    assert.ok(evidence.threadSafety.length > 0 && evidence.threadSafety.every((thread) => thread.includeMcp === false && thread.disableAgents === true), 'all actual model threads must be isolated evidence producers');
    const final = await data.readCharacter(entry.dir, fixture.character.id);
    const committed = await reviews.get(entry.dir, review.id);
    assert.equal(committed.state, 'committed'); assert.equal(final._enrichmentStatus, 'reviewed');
    for (const item of accepted) assert.deepEqual(item.keys.reduce((object, key) => object?.[key], final), item.value);
    assert.ok(final.background.includes(initial.background), 'original author limits must survive any accepted background addition'); assert.equal(final.authorNote, initial.authorNote); assert.equal(final.id, initial.id);
    assert.deepEqual(await data.readCharacter(entry.dir, 'untouched'), untouched);
    assert.deepEqual(await data.readCharacterMemory(entry.dir, fixture.character.id), memory);
    assert.equal(await data.readChapter(entry.dir, 'chapter-001.md'), chapter);
    const bytes = await fs.readFile(path.join(entry.dir, characterRelative));
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    assert.ok(committed.receipt.resources.some((resource) => resource.path === characterRelative && resource.afterHash === hash), 'receipt matches official readback');
    await ui(`if(document.querySelector('[data-testid="character-enrichment"]'))await click('关闭');await wait(()=>document.body.innerText.includes(${JSON.stringify(String(accepted[0].value))}),'saved fact visible');`);
    await shot('saved-live-readback');
    evidence.cases.push({ name: 'real-search-alias-extraction-ui-review-formal-readback', ok: true, reviewId: review.id, accepted, saved: final, receipt: committed.receipt, preservedOriginals: true });
    await fs.writeFile(path.join(out, 'review-committed.json'), JSON.stringify({ state: committed.state, decisions: committed.decisions, receipt: committed.receipt }, null, 2));
    if (process.env.MANA_IMPORT_LIVE_WITH_ANALYSIS === '1') evidence.realFileImport = await require('./import-analysis-live-flow')({ ui, shot, out });
    assert.ok(evidence.threadSafety.every((thread) => thread.includeMcp === false && thread.disableAgents === true));
    if (process.env.MANA_CHARACTER_ACCEPTANCE === '1') evidence.chatAcceptance = await require('./character-fact-chat-live-flow')({ win, ui, shot, out, entry, data, service, before: final });
    assert.deepEqual(await data.readCharacter(entry.dir, 'untouched'), untouched);
    assert.deepEqual(await data.readCharacterMemory(entry.dir, fixture.character.id), memory);
    assert.equal(await data.readChapter(entry.dir, 'chapter-001.md'), chapter);
    console.log('TEST_PASS real-search-alias-extraction-ui-review-formal-readback');
    const passed = evidence.realFileImport ? 3 : 2;
    console.log(`TEST_SUMMARY ${passed}/${passed} passed, 0 failed`);
    return { failed: 0 };
  } catch (error) { evidence.error = error.stack; await shot('failure'); console.error('TEST_FAIL live-enrichment-ui ' + error.message); console.log('TEST_SUMMARY 1 failed'); return { failed: 1 }; }
  finally { await save(); await runtime.disposeCodexSessionService(); await fs.rm(path.join(process.env.MANA_USER_DATA_ROOT, 'codex-home/auth.json'), { force: true }); }
}
module.exports = { runImportEnrichmentLiveUi };
