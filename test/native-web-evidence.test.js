'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readWebEvidence } = require('../src/main/codex-runtime/webEvidence');
const { checkAnchors, createEvidenceReview } = require('../src/main/import/nativeEvidenceReview');

test('thread-bound snapshots retain public output exactly and exclude reasoning and unrelated tools', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-web-evidence-'));
  try {
    const file = path.join(root, 'session.jsonl');
    const events = [
      {type:'session_meta',payload:{id:'test-thread'}},
      {type:'response_item',payload:{type:'reasoning',text:'PRIVATE'}},
      {type:'response_item',payload:{type:'custom_tool_call',name:'exec',call_id:'web'}},
      {type:'response_item',payload:{type:'custom_tool_call_output',call_id:'web',output:[{type:'input_text',text:'https://example.org/\nL7: 原文。\nL8: 限定。'}]}},
      {type:'response_item',payload:{type:'function_call',name:'shell',call_id:'other'}},
      {type:'response_item',payload:{type:'function_call_output',call_id:'other',output:'UNRELATED'}},
    ];
    await fs.writeFile(file, events.map(event=>JSON.stringify(event)).join('\n'));
    const manager = {codexHome:root,request:async(method,args)=>{assert.equal(method,'thread/read');assert.equal(args.threadId,'test-thread');return {thread:{id:'test-thread',path:file}};}};
    const result = await readWebEvidence(manager,'test-thread');
    assert.equal(result.blocks.length,1);
    assert.equal(result.blocks[0].text,'https://example.org/\nL7: 原文。\nL8: 限定。');
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    events[0].payload.id='another-thread';await fs.writeFile(file,events.map(event=>JSON.stringify(event)).join('\n'));
    await assert.rejects(readWebEvidence(manager,'test-thread'),/会话标识/);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('fabricated combined quotes trigger native repair; exact lines and author restrictions survive', async () => {
  const character={background:'作者限定：电视剧版，范围不明保持未知。'};
  const webEvidence={blocks:[{id:'web-0',text:'https://example.org/\nL1: TV edition\nL2: height: 165cm\nL3: weight: 61kg'}]};
  const candidate={sources:[{id:'s',url:'https://example.org/',identityQuote:'TV edition'}],sourceFacts:[{value:'身高165厘米，体重61公斤。',evidence:[{sourceId:'s',quote:'height: 165cm / weight: 61kg'}]}]};
  assert.equal(checkAnchors(candidate,webEvidence,character).length,1);
  const reviewer=createEvidenceReview(character);
  assert.ok(await reviewer.inspect({text:JSON.stringify(candidate),webEvidence,turnId:'t1'},0));
  candidate.sourceFacts[0].evidence=[{sourceId:'s',quote:'height: 165cm'},{sourceId:'s',quote:'weight: 61kg'}];
  candidate.verification={facts:[{index:0,status:'supported',reason:'TV edition identifies the version; both figures occur in its profile.'}],reconciliation:[{index:0,disposition:'corrected',reason:'Original figures retained; split unsupported joined quote into two exact citations.'}]};
  // A second per-draft disposition table is not an extra acceptance gate.
  delete candidate.verification.reconciliation;
  const response={text:JSON.stringify(candidate),webEvidence,turnId:'t2'};
  assert.equal(await reviewer.inspect(response,1),null);
  assert.equal(response.evidenceReview.rounds.length,2);
  assert.equal(response.evidenceReview.initialFacts[0].value,candidate.sourceFacts[0].value);
  // Exact quote presence alone is insufficient: semantic/version assessment is
  // produced by Codex, not inferred from keywords in the application.
  delete candidate.verification;
  assert.ok(await reviewer.inspect({text:JSON.stringify(candidate),webEvidence,turnId:'t3'},2));
  candidate.sourceFacts[0].evidence=[{sourceId:'existing',quote:character.background}];
  assert.deepEqual(checkAnchors(candidate,webEvidence,character),[]);
  candidate.sourceFacts[0].evidence[0].quote='作者限定：漫画版。';
  assert.equal(checkAnchors(candidate,webEvidence,character).length,1);
});

test('source identity, aliases and alternate forms cannot bypass evidence checks', () => {
  const candidate = {sources:[{id:'s',url:'https://example.org/',identityQuote:'identity invented'}],aliases:[{value:'別名',sourceId:'s',quote:'alias invented'}],sourceFacts:[],skins:[{name:'形态',appearance:'无依据的外貌'}]};
  const issues=checkAnchors(candidate,{blocks:[{id:'web-0',text:'https://example.org/ actual profile'}]},{});
  assert.equal(issues.length,3);
});

test('API dynamic tools use native repair and lossless fact mapping with the actual source owner', async () => {
  const runtime = require('../src/main/codex-runtime');
  const original = runtime.getCodexSessionService;
  const toolsModule=require('../src/main/import/nativeResearchTools'),oldTools=toolsModule.createResearchTools;
  const character = {id:'c',name:'甲',personality:'谨慎且会愤怒。',background:'已有能力及其代价。',quotes:['原台词'],_importAuthorConstraints:['仅正文版本；不采用后出的评论。']};
  const page = {url:'https://example.org/original',title:'原作人物',source:'wikipedia',text:'目标角色甲属于原作。正文记载其能辨别气味，但需要近距离。引用链接：https://example.org/unread'};
  const candidate = {sources:[{id:'s',url:page.url,title:page.title,identityStatus:'supported',identityQuote:'目标角色甲属于原作。'}],sourceFacts:[{topic:'能力',value:'能辨别气味；限近距离。',evidence:[{sourceId:'s',quote:'正文记载其能辨别气味，但需要近距离。'}]}]};
  toolsModule.createResearchTools=()=>require('./fixtures/native-web-candidate').researchTools(async()=>page);
  runtime.getCodexSessionService = () => ({runOneShot:async request => {
    assert.equal(request.webSearch,true);
    assert.equal(request.sourceDocuments,undefined);
    const search=await request.researchTools.execute('search_web',{query:'甲 原作'});
    const read=await request.researchTools.execute('fetch_web',{url:search.results[0].url});
    assert.equal(read.content,page.text);
    const webEvidence=request.researchTools.evidence(),researchActivity=request.researchTools.activity;
    assert.ok(request.text.includes(character._importAuthorConstraints[0]));
    const first={text:JSON.stringify(candidate),turnId:'first',webEvidence,researchActivity};
    assert.ok(await request.inspectWebResult(first,0));
    candidate.verification={facts:[{index:0,status:'supported',reason:'当前正文明确支持能力和距离限制'}]};
    const final={text:JSON.stringify(candidate),turnId:'final',modelId:'api-selected',webEvidence,researchActivity};
    assert.equal(await request.inspectWebResult(final,1),null);
    return final;
  }});
  try {
    const {merged}=await require('../src/main/import/nativeCharacterResearch').researchCharacter(character,{work:'原作',sphere:'global',outputLanguage:'zh'},{route:{connection:{kind:'api',baseUrl:'https://example.invalid'},model:{id:'fixture'}}});
    assert.equal(merged._enrichmentSource,'codex-native-search-tools');
    assert.equal(merged._proposedFacts.background[0].value,character.background+'\n能辨别气味；限近距离。');
    assert.equal(merged.personality,character.personality);
    assert.deepEqual(merged.quotes,character.quotes);
    assert.deepEqual(merged._importAuthorConstraints,character._importAuthorConstraints);
    assert.equal(merged._enrichmentEvidence.pages[0].text,page.text);
    assert.deepEqual(merged._enrichmentEvidence.searchActivity.map(activity=>activity.tool),['search_web','fetch_web']);
    assert.equal(merged._enrichmentEvidence.webEvidence.blocks[0].sha256,require('node:crypto').createHash('sha256').update(page.text).digest('hex'));
    assert.equal(merged._enrichmentEvidence.evidenceReview.rounds.length,2);
    const {anchor}=require('../src/main/import/nativeEvidenceReview');
    assert.equal(anchor('正文记载其能辨别气味，但需要近距离。','https://example.org/unread',merged._enrichmentEvidence.webEvidence),null,'a link inside a page cannot impersonate a fetched source');
  } finally { runtime.getCodexSessionService=original;toolsModule.createResearchTools=oldTools; }
});
