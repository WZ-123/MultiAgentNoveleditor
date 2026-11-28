'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const profile=require('../src/main/import/styleProfile'),voice=require('../src/main/import/styleVoice');
const source='甲说：“您先请……不，我还想问一句。”\n乙说：“不成。今晚不成。”';
function claims(){return [...require('./fixtures/style-profile.cjs').claims(source),{dimension:'language',interpretation:'甲紧张时在敬语后改口。',mechanism:'请求延迟和自我修正',conditions:'初遇、紧张',exceptions:'其他关系未知',scope:'local',evidence:[{quote:source.split('\n')[0],startLine:1,endLine:1}],voice:{kind:'character',owner:'甲',attribution:'individual',trigger:'初次请求，想问又退缩',function:'显出犹疑',unknown:'不是全书固定口癖，信仰未知',actorCues:[{situation:'request',move:'self_correction'}]}}];}
function context(){const p=profile.createProfile('有依据的声音资料。',claims(),source);return {actors:[{characterRef:'character:a',card:{content:JSON.stringify({name:'甲'})}},{characterRef:'character:b',card:{content:JSON.stringify({name:'乙'})}}],sharedSources:[{resourceRef:'style:memory',...profile.contextProfile(profile.attachProfile('有依据的声音资料。',p))}]};}
test('voice conclusions retain stable IDs, exact source positions, and unknown attribution without inventing evidence',()=>{
 const cs=claims(),p=profile.createProfile('资料',cs,source),p2=profile.createProfile('资料',cs,source);
 assert.deepEqual(p.claims.map(c=>c.id),p2.claims.map(c=>c.id));assert.equal(p.voiceVersion,1);
 const revised=structuredClone(cs);revised.at(-1).conditions='亲密关系';assert.notEqual(p.claims.at(-1).id,profile.createProfile('资料',revised,source).claims.at(-1).id);
 assert.throws(()=>profile.createProfile('资料',cs,'毫不相关的原文。'),/引文或位置/);
 const raw=profile.attachProfile('资料',p);assert.equal(profile.contextProfile(raw).styleProfile.voice.status,'supported');
 assert.equal(profile.contextProfile(raw.replace('资料','手动新结论')).styleProfile.voice.claims.length,0);
 const tampered=structuredClone(p);tampered.claims.at(-1).voice.owner='乙';assert.equal(profile.readProfile(profile.attachProfile('资料',tampered)).status,'stale_evidence');
 const legacy=profile.createProfile('旧资料',cs.filter(c=>!c.voice),source);assert.equal(profile.contextProfile(profile.attachProfile('旧资料',legacy)).styleProfile.voice.status,'missing');
 assert.equal(profile.contextProfile('手写旧文风').styleProfile.voice.status,'legacy_missing');
});
test('actors see only their own closed performance moves; quotes, hidden identities and cultural assumptions cannot cross',()=>{
 const c=context(),own=voice.actorView(c,{name:'甲'}),other=voice.actorView(c,{name:'乙'});
 assert.equal(own.cues.length,1);assert.equal(other.cues.length,0);assert.equal(voice.actorView(c,{name:'人物一'}).status,'missing');
 c.sharedSources[0].styleProfile.voice.claims.at(-1).voice.trigger='SECRET_LATER_BIRTH';c.sharedSources[0].styleProfile.voice.claims.at(-1).mechanism='HIDDEN_PERSON';
 const packet=JSON.stringify(voice.actorView(c,{name:'甲'}));assert(!packet.includes('SECRET'));assert(!packet.includes('HIDDEN'));assert(!packet.includes('您先请'));assert(!packet.includes('甲'));
 c.actors[0].card.content=JSON.stringify({name:'陌生人',aliases:['甲']});assert.equal(voice.actorView(c,{name:'陌生人',characterRef:'character:a'}).cues.length,1);assert(!JSON.stringify(voice.actorView(c,{name:'陌生人',characterRef:'character:a'})).includes('甲'));
 c.actors[0].card.content=JSON.stringify({name:'甲'});c.actors.push(c.actors[0]);assert.equal(voice.actorView(c,{name:'甲'}).status,'missing');
 const bad=claims();bad.at(-1).voice.attribution='shared';assert(voice.issues(bad).length);bad.at(-1).voice.attribution='individual';bad.at(-1).voice.actorCues[0].move='后来身世';assert(voice.issues(bad).length);
});
test('new actor packets carry voices, old frozen sessions keep their input contract',()=>{
 const s={context:context(),craftContract:{version:3},participants:[{name:'甲',characterRef:'character:a',selfFacts:[],subjectiveBaseline:[]}],rounds:[],perceptions:[]};
 const actor=require('../src/main/codex-runtime/roleplaySession').actorInput;
 assert.equal(actor(s,'character:a').voice.cues.length,1);const personal=actor({...s,protocolVersion:6},'character:a');assert.equal(personal.voice.cues.length,1);assert.equal(personal.voice.cues[0].claimId,undefined);assert.equal(personal.voice.boundary,undefined);s.craftContract.version=2;assert.equal(actor(s,'character:a').voice,undefined);
});
test('re-review requires actual old/current citations; losses route through current prose evidence, indirect speech is allowed',()=>{
 const jobs=require('../src/main/codex-runtime/narrativeReviewJobs'),craft=require('../src/main/codex-runtime/fictionCraft');
 const sources=[{resourceRef:'chapter:x',kind:'chapter',content:'我说自己有话问她。'}],b={craftVersion:craft.version,targets:['chapter:x'],sources,citations:jobs.citationCatalogue(sources),previousDrafts:[{contents:{'chapter:x':'“您先请……不，我还想问一句。”\n\n\n停住。\n','chapter:private':'HIDDEN_OTHER_DRAFT'}}]};
 assert(!jobs.reviewInput(b).includes('HIDDEN_OTHER_DRAFT'));
 const view=JSON.parse(jobs.reviewInput(b).split('\n').at(-1));assert.equal(view.previousDrafts.map(c=>c.quote).join('\n'),b.previousDrafts[0].contents['chapter:x']);
 const props=jobs.makeReviewSchema(b).properties.draftComparisons.items.properties;
 const raw={issues:[],resolutions:[],reviews:[],readingAssessment:{decision:'ready',rationale:'需比较阅读效果',observations:[]},draftComparisons:[{previousCitationId:props.previousCitationId.enum[0],current:{citationId:b.citations[0].citationId},status:'problem',effect:'转述抹去临时改口的犹疑。',goal:'恢复犹疑对请求的影响。'}]};
 const result=jobs.resolveReview(structuredClone(raw),b);assert.equal(result.readingAssessment.decision,'revise');assert.equal(result.issues[0].evidence[0].quote,sources[0].content);assert.equal(result.draftComparisons[0].previous.quote,'“您先请……不，我还想问一句。”');
 raw.draftComparisons[0].status='effective';raw.readingAssessment.observations=[{dimension:'voice',status:'effective',evidence:[{citationId:b.citations[0].citationId}],relationship:'本处概述重复请求有效',goal:''}];assert.equal(jobs.resolveReview(structuredClone(raw),b).issues.length,0);
 raw.draftComparisons[0].previousCitationId='invented';assert.throws(()=>jobs.resolveReview(raw,b),/comparison_invalid/);
 delete raw.draftComparisons;assert.throws(()=>jobs.resolveReview(raw,b),/comparison_missing/);
});

test('standard writing context delivers the same host voice contract without requiring enactment',async()=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mana-voice-context-'));
 try{await fs.mkdir(path.join(dir,'style'));await fs.writeFile(path.join(dir,'style/memory.md'),'旧版文风。');const c=await require('../src/main/codex-runtime/writingContext').buildWritingContext({dir},{taskConstraints:{}});assert.deepEqual(c.writingContract,require('../src/main/codex-runtime/fictionCraft').contract);assert.equal(c.sharedSources.find(s=>s.resourceRef==='style:memory').styleProfile.voice.status,'legacy_missing');assert.equal(c.actors.length,0);}finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('default formal style reader delivers structured voices without archive pagination; forged or partial reads cannot claim them',async()=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mana-voice-reader-'));
 try{
  await fs.mkdir(path.join(dir,'style'));const p=profile.createProfile('有据文风',claims(),source),raw=profile.attachProfile('有据文风',p);await fs.writeFile(path.join(dir,'style/memory.md'),raw);
  process.env.MANA_USER_DATA_ROOT=path.join(dir,'test-data');
  const ctx={novel:{id:'test',dir},novelDir:dir},tool=require('../src/main/mcp/tools').getToolByName('read_novel_resource');const result=await tool.handler({resourceRef:'style:memory'},ctx),v=result.structuredContent;
  assert.equal(v.nextCursor,null);assert.equal(v.content,'有据文风');assert.equal(v.styleProfile.voice.status,'supported');assert(!JSON.stringify(v).includes('sourceSnapshot'));assert.equal(v.writingContract.voice,require('../src/main/codex-runtime/fictionCraft').contract.voice);
  const resource=await require('../src/main/mcp/novelResources').readResource(ctx.novel,'style:memory'),read={type:'mcpToolCall',tool:'read_novel_resource',status:'completed',result};const reads=require('../src/main/codex-runtime/readEvidence');assert(reads.completeReadRefs([read],[resource]).has('style:memory'));
  const fake=structuredClone(read);fake.result.structuredContent.styleProfile.voice.claims[0].voice.owner='伪造';assert(!reads.completeReadRefs([fake],[resource]).has('style:memory'));
  const page=await tool.handler({resourceRef:'style:memory',limit:3},ctx);assert.equal(page.structuredContent.styleProfile,undefined);assert(!reads.completeReadRefs([{...read,result:page}],[resource]).has('style:memory'));
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
