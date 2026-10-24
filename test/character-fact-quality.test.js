'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mana-character-quality-'));
process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
const runtime = require('../src/main/codex-runtime');
const service = runtime.getCodexSessionService();
const original = service.runOneShot;
const { CHARACTER_FACT_POLICY, CHAT_CHARACTER_FACT_POLICY, FACT_STYLE } = require('../src/main/import/characterFactPolicy');
const {candidate: webCandidate, completeResearch, researchTools} = require('./fixtures/native-web-candidate');
const enricher = require('../src/main/import/characterEnricher');
const requests = [];
let output = '{}',researchPage={url:'https://example.invalid/q',title:'青禾',text:'青禾做事谨慎。'};
const toolsModule=require('../src/main/import/nativeResearchTools'),originalTools=toolsModule.createResearchTools;
toolsModule.createResearchTools=()=>researchTools(async()=>researchPage);
const fixtureRoute={connection:{kind:'api',baseUrl:'https://example.invalid'},model:{id:'fixture'}};
service.runOneShot = async request => {
  requests.push(request);
  if(request.researchTools) {
    const parsed=JSON.parse(output);return completeResearch(request,parsed.fields || {},parsed.skins || []);
  }
  if(request.inspectResult) {
    const data=JSON.parse(output); const quote='青禾是巡尉，做事谨慎。';
    data.forEach(item=>item.evidence=Object.fromEntries(Object.keys(item).filter(k=>k!=='evidence').map(k=>[k,{quote}])));
    for(let i=0;i<request.maxTurns;i++) {
      const response={text:JSON.stringify({data,authorConstraints:[],verification:{status:'supported',sourceChecked:true}}),threadId:'fixture',turnId:String(i),items:[{type:'commandExecution',status:'completed'}]};
      if(!await request.inspectResult(response))return response;
    }
    throw Error('fixture inspection exhausted');
  }
  return {text:output};
};

async function main() {
  let count = 0;
  const check = async (name, fn) => { await fn(); count++; console.log('PASS ' + name); };
  try {
    await check('native source facts keep categories open and never copy page introductions mechanically', () => {
      const base={id:'a',background:'已有作者限制。'};
      const result=webCandidate(base,{abilities:'能力只持续十秒。'},'能力只持续十秒。');
      assert.equal(result.appearance,undefined);assert.equal(result.personality,undefined);assert.equal(result.quotes,undefined);
      assert.equal(result._proposedFacts.background[0].value,'已有作者限制。\n能力只持续十秒。');
      assert.equal(result._enrichmentEvidence.sourceFacts[0].destination,'background');
    });
    await check('skin dialogue and source variants stay distinct without fabricated combinations', () => {
      const a={name:'常服',outfit:'蓝衣',quotes:'第一句。'},b={name:'常服',outfit:'红衣',quotes:'请进。'};
      const old={id:'a',skins:[a]};const merged=webCandidate(old,{},'原文',[b]);
      assert.deepEqual(merged.skins,[a,b]);assert.deepEqual(old.skins,[a]);
    });
    await check('production dynamic research receives shared style, full source and native evidence review', async () => {
      output=JSON.stringify({fields:{personality:'谨慎'},skins:[]});
      const source='青禾做事谨慎。'.repeat(8),base={id:'qinghe',name:'青禾',personality:'也会生气。',authorNote:'仅采用电视剧版；不得混用漫画经历'};
      researchPage={url:'https://example.invalid/q',title:'青禾',text:source};
      const result=await require('../src/main/import/nativeCharacterResearch').researchCharacter(base,{outputLanguage:'zh'},{route:fixtureRoute});
      assert.ok(requests.at(-1).text.includes(base.authorNote));assert.ok(requests.at(-1).text.includes(FACT_STYLE));
      assert.equal(requests.at(-1).readOnly,true);assert.equal(requests.at(-1).webSearch,true);assert.equal(requests.at(-1).sourceDocuments,undefined);
      assert.equal(result.merged._enrichmentEvidence.webEvidence.blocks[0].text,source);
      assert.equal(result.merged._proposedFacts.personality[0].value,'也会生气。\n谨慎');
      assert.equal(result.merged._enrichmentEvidence.evidenceReview.rounds.length,2);
    });
    await check('existing costume plus new sourced variant reaches review and survives approved save', async () => {
      const dir = path.join(root, 'skin-review');
      await require('../src/main/store/paths').ensureNovelLayout(dir);
      const data = require('../src/main/store/novelData');
      const oldSkin = { name: '常服', outfit: '蓝衣', scenario: '第一章' };
      const newSkin = { name: '常服', outfit: '红衣', scenario: '旧版', evidence: { outfit: { quote: '旧版穿红衣。' } } };
      const base = { id: 'qinghe', name: '青禾', skins: [oldSkin], background: '治疗需接触十秒；两小时内不能再次使用。' };
      await data.writeCharacter(dir, base);
      const candidate = webCandidate(base, {}, '旧版穿红衣。', [newSkin]);
      const prepared = await require('../src/main/import/characterUpdates').saveEnrichment(dir, [base], [candidate]);
      const reviews = require('../src/main/import/reviewStore');
      const review = await reviews.get(dir, prepared.reviewId);
      assert.ok(review.fields.some(field => field.keys.includes('skins')));
      assert.deepEqual((await data.readCharacter(dir, base.id)).skins, [oldSkin]);
      await reviews.decide(dir, review.id, Object.fromEntries(review.fields.map(field => [field.id, 0])));
      await reviews.finish(dir, review.id, true);
      const saved = await data.readCharacter(dir, base.id);
      assert.deepEqual(saved.skins, [oldSkin, newSkin]);
      assert.equal(saved.background, base.background);
    });
    await check('regeneration uses native source contract; AI merge retains shared policy and original bytes', async () => {
      output = JSON.stringify([{ id: 'qinghe', name: '青禾', personality: '谨慎', background: '巡尉。', evidence: { quote: '青禾是巡尉，做事谨慎。' } }]);
      const cards = await require('../src/main/import/analyzer').extractCharacters('青禾是巡尉，做事谨慎。'.repeat(10));
      assert.equal(cards[0].personality, '谨慎');
      assert.ok(requests.at(-1).text.includes('完整保留有效信息'));
      const old = '{\n "personality": "用户原始文案\\n仍要原样保留"\n}\n';
      output = JSON.stringify({ status: 'keep_existing', content: null });
      assert.equal(await require('../src/main/import/aiMerge').aiMerge('{}', old, 'character', '原样保留现有版本'), old);
      assert.ok(requests.at(-1).text.includes(CHARACTER_FACT_POLICY));
      assert.equal(requests.at(-1).readOnly, true);
      assert.equal(requests.at(-1).skillName, undefined);
      output = JSON.stringify({ status: 'merged', content: '保留比喻及逐字例句。' });
      await require('../src/main/import/aiMerge').aiMerge('比喻', '例句', 'style', '合并文风要求');
      assert.ok(!requests.at(-1).text.includes(CHARACTER_FACT_POLICY));
      assert.ok(requests.at(-1).text.includes('保留有依据的文风特征'));
      const context = require('../src/main/codex-runtime/codexSessionService').additionalContext({}, {});
      assert.equal(context.characterFactPolicy.value, CHAT_CHARACTER_FACT_POLICY);
      assert.ok(context.characterFactPolicy.value.includes(FACT_STYLE));
      assert.ok(!context.characterFactPolicy.value.includes('additionalQuotes'), 'extraction schema must not constrain ordinary chat');
    });
    await check('per-field evidence uses its own quote, including punctuation mismatches, without asserting semantic truth', () => {
      const source = '甲寡言。甲不是孤儿。';
      const card = require('../src/main/import/nativeAnalysis').attachEvidence({ id: 'a', name: '甲', personality: '寡言', background: '孤儿', evidence: {
          personality: { quote: '甲寡言。' }, background: { quote: '甲不是孤儿！' },
        } }, source);
      assert.equal(card._analysisCandidates.personality[0].sources[0].quoteExists, true);
      assert.equal(card._analysisCandidates.background[0].sources[0].quoteExists, false);
      const checkEvidence = require('../src/main/import/fieldEvidence').checkFieldEvidence;
      const wrapped = checkEvidence({ quote: '甲是巡尉。作者限制：家庭未设定。' }, '甲是巡尉。\n作者限制：家庭未设定。');
      assert.equal(wrapped.citations[0].quote, '甲是巡尉。\n作者限制：家庭未设定。');
      assert.equal(wrapped.citations[0].modelQuote, '甲是巡尉。作者限制：家庭未设定。');
      assert.equal(wrapped.quoteExists, true);
      assert.equal(checkEvidence({ quote: '甲是孤儿。' }, '甲不是孤儿。').quoteExists, false);
      assert.equal(checkEvidence({ quote: '甲乙' }, '甲 乙；甲\n乙').quoteExists, false, 'ambiguous formatting matches must not choose a source span');
      assert.equal(card._analysisCandidates.background[0].sources[0].evidence.quote, '甲不是孤儿！');
      assert.equal(card.background, '孤儿', 'unsupported model output stays reviewable, not silently rewritten as a verified fact');
    });
    await check('all field citations survive native mapping and approved review without losing the original', async () => {
      const source='甲是巡尉。作者规定甲的家庭经历未设定。',base={id:'a',name:'甲',background:'巡尉'};
      const candidate=webCandidate(base,{background:{value:'家庭经历未设定。',quotes:['甲是巡尉。','作者规定甲的家庭经历未设定。']}},source);
      const citations=candidate._proposedFacts.background[0].sources;
      assert.deepEqual(citations.map(c=>c.quoteExists),[true,true,true]);
      assert.equal(citations[0].source,'existing-character');assert.equal(citations[0].url,undefined);
      const dir=path.join(root,'citation-review');await require('../src/main/store/paths').ensureNovelLayout(dir);
      const data=require('../src/main/store/novelData'),reviews=require('../src/main/import/reviewStore');await data.writeCharacter(dir,base);
      const prepared=await require('../src/main/import/characterUpdates').saveEnrichment(dir,[base],[candidate]);const pending=await reviews.get(dir,prepared.reviewId);
      await reviews.decide(dir,pending.id,Object.fromEntries(pending.fields.map(f=>[f.id,0])));await reviews.finish(dir,pending.id,true);
      const saved=await data.readCharacter(dir,base.id);assert.equal(saved.background,'巡尉\n家庭经历未设定。');
      const durable=await reviews.get(dir,saved._factReviewId);assert.deepEqual(durable.fields.find(f=>f.keys.includes('background')).candidates[0].sources.map(c=>c.quote),citations.map(c=>c.quote));
    });
    await check('long dynamic page retains version heading and tail in the tool evidence snapshot', async () => {
      const source='电视剧版本\n'+'已有事实。'.repeat(15000)+'\n最后限制：只能维持二十四小时。';
      const countBefore=requests.length;output=JSON.stringify({fields:{},skins:[]});
      researchPage={url:'https://example.invalid/q',title:'甲',text:source};
      const {merged}=await require('../src/main/import/nativeCharacterResearch').researchCharacter({name:'甲',authorNote:'仅电视剧'},{outputLanguage:'zh'},{route:fixtureRoute});
      assert.equal(requests.length,countBefore+1);assert.equal(merged._enrichmentEvidence.webEvidence.blocks[0].text,source);
    });
    await check('native research preserves cultural routing and distinguishes author evidence from web claims', async () => {
      const { researchPrompt, prepareCandidate } = require('../src/main/import/nativeCharacterResearch');
      const character = { id: 'native-a', name: '甲', background: '作者限制：仅电视剧，家庭未知。', _importVerification: { status: 'unresolved', sourceChecked: true, notes: '来源版本尚有未决意见。' } };
      const routing = { work: '作品', sphere: 'western-en', searchLanguage: 'en-US', preferredSources: ['fandom', 'wikipedia'], outputLanguage: 'zh-CN' };
      const prompt = researchPrompt(character, routing);
      assert.ok(prompt.includes(JSON.stringify(routing)));
      assert.ok(prompt.includes(JSON.stringify(character._importVerification)));
      assert.ok(!require('../src/main/import/nativeEvidenceReview').authorTexts(character).includes(character._importVerification.notes), 'model opinion cannot become author evidence');
      const text = JSON.stringify({ sources: [{ id: 's1', url: 'https://example.invalid/tv', title: '电视剧角色', identityStatus: 'supported' }], sourceFacts: [{ topic: '能力', field: 'abilities', value: '能力持续24小时。', evidence: [{ sourceId: 'existing', quote: character.background }, { claim: '能力持续24小时', sourceId: 's1', quote: 'Lasts 24 hours.', location: 'Abilities' }] }, { topic: '装备限制', value: '装备只能使用一次，使用后损坏。', evidence: [{ sourceId: 's1', quote: 'Single use, breaks afterward.' }] }] });
      assert.throws(() => prepareCandidate(character, routing, { text, items: [] }), /实际联网活动/);
      const candidate = prepareCandidate(character, routing, { text, items: [{ type: 'webSearch', action: { type: 'search', query: '甲 TV' } }] });
      assert.equal(candidate._enrichmentEvidence.sourceFacts.length, 2);
      assert.ok(candidate._proposedFacts.background[0].value.includes('装备只能使用一次，使用后损坏。'));
      assert.ok(candidate._proposedFacts.background[0].value.startsWith(character.background));
      assert.ok(candidate._enrichmentEvidence.sourceFacts.every(fact => fact.destination === 'background'));
      const dir = path.join(root, 'native-search-review');
      await require('../src/main/store/paths').ensureNovelLayout(dir);
      const data = require('../src/main/store/novelData'), reviews = require('../src/main/import/reviewStore');
      await data.writeCharacter(dir, character);
      const prepared = await require('../src/main/import/characterUpdates').saveEnrichment(dir, [character], [candidate]);
      const review = await reviews.get(dir, prepared.reviewId);
      const sources = review.fields.find(field => field.keys.includes('background')).candidates[0].sources;
      assert.equal(sources[0].source, 'existing-character');
      assert.equal(sources[0].quoteExists, true);
      assert.equal(sources[0].url, undefined, 'author quote cannot be assigned a webpage URL');
      assert.equal(sources[2].claim, '能力持续24小时');
      assert.equal(sources[2].location, 'Abilities');
      assert.equal(sources[2].quoteExists, false, 'absent tool snapshot must not verify a quote');
      await reviews.decide(dir, review.id, Object.fromEntries(review.fields.map(field => [field.id, 0])));
      await reviews.finish(dir, review.id, true);
      assert.equal((await data.readCharacter(dir, character.id)).background, candidate._proposedFacts.background[0].value);
      const route = { connection: { kind: 'codexSubscription' }, model: {} };
      const normal = await service._threadConfig(route, '', 'test', { includeMcp: false, disableAgents: true });
      const search = await service._threadConfig(route, '', 'test', { includeMcp: false, disableAgents: true, webSearch: true });
      const source = await service._threadConfig(route, '', 'test', { includeMcp: false, disableAgents: true, readSourceFiles: true });
      assert.equal(source.features.shell_tool, true);
      assert.equal(source.features.apply_patch_freeform, false);
      assert.equal(source.mcp_servers, undefined);
      assert.equal(normal.features.shell_tool, undefined);
      assert.equal(normal.web_search, undefined);
      assert.equal(search.web_search, 'live');
      assert.equal(search.mcp_servers, undefined);
      assert.equal(search.features.multi_agent, false);
      await assert.rejects(original.call(service, { webSearch: true, readOnly: false }), /独立的只读检索任务/);
      await assert.rejects(original.call(service, { webSearch: true, readOnly: true, isolatedIdentity: true }), /独立的只读检索任务/);
    });
    await check('explicit enrichment reruns previously successful cards through native research', async () => {
      const config = require('../src/main/modelConfig');
      const oldRoute = config.activeRoute, oldRun = service.runOneShot;
      const character = { id: 'repeat', name: '甲', isOriginal: false, sourceWork: '鬼灭之刃', _enrichmentStatus: 'success', authorNote: '仅第一季' };
      let called = 0;
      try {
        config.activeRoute = async () => ({ connection: { kind: 'codexSubscription' }, model: {} });
        service.runOneShot = async request => {
          called++;
          assert.equal(request.webSearch, true);
          assert.equal(request.readOnly, true);
          assert.ok(request.text.includes(character.authorNote));
          assert.ok(request.text.includes('east-asian-jp'));
          assert.equal(typeof request.inspectWebResult, 'function');
          return { text: JSON.stringify({ sources: [], sourceFacts: [] }), items: [{ type: 'webSearch' }], evidenceReview: { authority: 'native-codex-review' } };
        };
        const result = await enricher.enrichCharacters([character], null);
        assert.equal(called, 1, 'prior success is not a reason to suppress a new user request');
        assert.equal(result[0]._enrichmentSource, 'codex-native-web-search');
        assert.equal(result[0].authorNote, character.authorNote);
      } finally { config.activeRoute = oldRoute; service.runOneShot = oldRun; }
    });
    await check('native supplementation preserves legacy array dialogue instead of replacing it with new text', () => {
      const base={id:'a',name:'甲',quotes:['第一句。','第二句。']};
      const candidate=require('../src/main/import/nativeCharacterResearch').prepareCandidate(base,{}, {
        items:[{type:'webSearch'}],text:JSON.stringify({sources:[],sourceFacts:[{field:'quotes',value:'第三句。',evidence:[]}]}),
      });
      assert.deepEqual(candidate._proposedFacts.quotes[0].value,['第一句。','第二句。','第三句。']);
      assert.deepEqual(base.quotes,['第一句。','第二句。']);
      assert.deepEqual(require('../src/main/import/nativeEvidenceReview').checkAnchors({sources:[],sourceFacts:[{value:'旧台词',evidence:[{sourceId:'existing',quote:'第二句。'}]}]}, {}, base), []);
    });
    await check('native evidence continuation keeps one thread, rebinds turns and archives once', async () => {
      const threadId = 'evidence-thread';
      const file = path.join(root,'evidence.jsonl');
      fs.writeFileSync(file,[{type:'session_meta',payload:{id:threadId}},{type:'response_item',payload:{type:'custom_tool_call',name:'exec',call_id:'web'}},{type:'response_item',payload:{type:'custom_tool_call_output',call_id:'web',output:'https://example.org/ source text'}}].map(e=>JSON.stringify(e)).join('\n'));
      const saved={start:service._startThread,turn:service._startNativeTurn,archive:service.archiveThread,manager:service.processManager};
      let turns=0,archives=0,sourceDirectory;
      try {
        service._startThread=async(_route,payload)=>{ if(payload.sourceRoot){sourceDirectory=payload.sourceRoot;assert.equal(fs.readFileSync(path.join(sourceDirectory,'source.txt'),'utf8'),'原文：作者限制。');assert.equal(payload.includeMcp,false);assert.equal(payload.disableAgents,true);}return threadId;};
        service.processManager={codexHome:root,request:async(method)=>{assert.equal(method,'thread/read');return {thread:{id:threadId,path:file}};}};
        service.archiveThread=async id=>{assert.equal(id,threadId);archives++;};
        service._startNativeTurn=async params=>{
          const run=[...service.activeRuns.values()].find(run=>run.threadId===threadId);
          assert.ok(run); assert.equal(run.turnId,'');
          assert.equal(params.approvalPolicy,'never');
          const id='turn-'+(++turns);
          setImmediate(async()=>{
            if(run.sourceRoot) {
              await service._onNotification({method:'item/completed',params:{threadId,turnId:id,item:{type:'commandExecution',id:'failed-read-'+turns,status:'failed',exitCode:1,aggregatedOutput:'no matching source line'}}});
              assert.ok(service.activeRuns.has(run.runId),'a read-only command miss must return to native reasoning instead of interrupting');
            }
            run.text='candidate-'+turns;run.items=[{type:'webSearch',id}];
            service._finishRun(run.runId);
            run.finalizing=Promise.resolve();
            service._emitEvent({type:'turn_completed',runId:run.runId});
          });
          return {turn:{id}};
        };
        const result=await original.call(service,{text:'research',route:{connection:{kind:'codexSubscription'},model:{id:'test'}},readOnly:true,webSearch:true,inspectWebResult:async(response,index)=>{
          assert.equal(response.webEvidence.blocks.length,1);
          return index===0?'verify and repair':null;
        }});
        assert.equal(turns,2);assert.equal(archives,1);assert.equal(result.text,'candidate-2');assert.equal(result.items.length,2);
        assert.equal(service.activeRuns.size,0);
        turns=0;archives=0;
        const sequential=await original.call(service,{text:'source 1',sourceDocuments:[{name:'source.txt',text:'原文：作者限制。'}],route:{connection:{kind:'codexSubscription'},model:{id:'test'}},readOnly:true,maxTurns:7,inspectResult:async(response,index)=>{
          assert.equal(response.webEvidence,undefined);
          return index<6?'next source or evidence review':null;
        }});
        assert.equal(turns,7);assert.equal(archives,1);assert.equal(sequential.items.length,7);assert.ok(sourceDirectory);assert.equal(fs.existsSync(sourceDirectory),false);
        await assert.rejects(original.call(service,{text:'unsafe',inspectResult:()=>null}),/只读/);

      } finally { service._startThread=saved.start;service._startNativeTurn=saved.turn;service.archiveThread=saved.archive;service.processManager=saved.manager; }
    });
    console.log(`character-fact-quality: ${count}/${count} groups passed (transport fixtures, not semantic model validation)`);
  } finally {
    service.runOneShot = original;toolsModule.createResearchTools=originalTools;
    await runtime.disposeCodexSessionService();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
