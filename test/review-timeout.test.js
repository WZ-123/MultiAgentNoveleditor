'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const limits=require('../src/main/codex-runtime/limits');
test('review inference and rendezvous finish before the MCP tool deadline',()=>{
 assert(limits.REVIEW_INFERENCE_TIMEOUT_MS<limits.REVIEW_RENDEZVOUS_TIMEOUT_MS);assert(limits.REVIEW_RENDEZVOUS_TIMEOUT_MS<limits.MCP_TOOL_TIMEOUT_SEC*1000);
 assert.equal(limits.oneShotTimeoutMs({purpose:'writing_candidate_review',override:600000}),540000);assert.equal(limits.oneShotTimeoutMs({purpose:'narrative_review'}),540000);
 for(const purpose of ['roleplay_setup','roleplay_requirements','roleplay_director','roleplay_resolution_review','roleplay_personal_input_review','roleplay_local_repair_review','roleplay_author','roleplay_composition']){assert.equal(limits.oneShotTimeoutMs({purpose}),540000);assert.equal(limits.oneShotTimeoutMs({purpose,override:1234}),1234);}
 assert.equal(limits.oneShotTimeoutMs({purpose:'roleplay_actor'}),180000);
 assert.equal(limits.oneShotTimeoutMs({purpose:'import_extraction',hasSourceDocuments:true}),1800000);assert.equal(limits.oneShotTimeoutMs({purpose:'other',override:1234}),1234);
});
async function scenario({resultAtSecondPoll=false,cancel=false}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-review-timeout-'));process.env.MANA_USER_DATA_ROOT=root;const runs=require('../src/main/store/chatRuns');const run={runId:'slow-review',status:'running',version:1};await runs.save(run);
 const realNow=Date.now,realTimer=global.setTimeout;let now=0,polls=0;
 Date.now=()=>now;
 global.setTimeout=(fn,ms,...args)=>{
  if(ms!==100)return realTimer(fn,ms,...args);
  return realTimer(async()=>{try{now+=120000;polls++;
   if(cancel&&polls===1)await runs.save({...run,cancelRequested:true,version:2});
   if(resultAtSecondPoll&&polls===2){const dir=path.join(root,'narrative-review-jobs'),name=(await fs.readdir(dir)).find(n=>n.endsWith('.json')&&!n.endsWith('.result.json'));await fs.writeFile(path.join(dir,name.replace('.json','.result.json')),JSON.stringify({ok:true,review:{decision:'ready',actualSlowResult:true}}));}
   fn(...args);
  }catch(e){fn(...args);}},0);
 };
 try{return {value:await require('../src/main/codex-runtime/narrativeReviewJobs').requestCandidateReview(run,'prep',1),polls};}
 finally{Date.now=realNow;global.setTimeout=realTimer;await fs.rm(root,{recursive:true,force:true});}
}
test('a real rendezvous result at 240 seconds is accepted instead of failing at the old 200 seconds',async()=>{const r=await scenario({resultAtSecondPoll:true});assert.equal(r.polls,2);assert.equal(r.value.actualSlowResult,true);});
test('review waiting still has a finite bound and stops when the parent is cancelled',async()=>{await assert.rejects(scenario({}),/候选审查超时/);await assert.rejects(scenario({cancel:true}),/候选所属任务已停止/);});
test('a bounded parent one-shot keeps the same timeout in its isolated identity service',async()=>{
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');let called=false;const identity={async runOneShot(options){called=true;assert.equal(this.oneShotTimeoutMs,4321);assert.equal(options.isolatedIdentity,true);return {text:'{"ok":true}'};}};
 const parent={identityRuntime:false,oneShotTimeoutMs:4321,identityService:identity};const route={connection:{kind:'api',templateId:'kimi-coding',name:'Kimi'},model:{id:'k3.1-pro-highspeed',capabilities:{contextWindow:1048576,inputModalities:['text'],reasoningEfforts:['max']}},reasoningEffort:'max'};
 const output=await CodexSessionService.prototype.runOneShot.call(parent,{text:'bounded independent request',route,readOnly:true,isolatedIdentity:true});assert(called);assert.equal(output.text,'{"ok":true}');
});
