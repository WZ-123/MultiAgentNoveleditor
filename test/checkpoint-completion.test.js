'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {continueWithProse}=require('./checkpoint-completion.cjs');
function fixture(){return {round:58,ended:false,status:'running',feedback:[],events:[{id:'kept-58'}],narrativeState:{revision:69,journal:[{id:'accepted-preparation-59'}]}};}
const finished={content:'完整正文',reviewPassed:true,chapterComplete:true};
test('a complete intermediate draft ends authoring without declaring the enactment finished',async()=>{
 const s=fixture(),journal=structuredClone(s.narrativeState.journal);let batches=0,drafts=0;
 const result=await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>1,checkpoint:async()=>{},executeBatch:async()=>{batches++;s.round+=12;s.narrativeState.revision++;s.status='paused';s.pauseReason='round_budget';},draft:async({phase,deadlineAt})=>{drafts++;assert.equal(phase,'intermediate');assert.equal(deadlineAt,150);return finished;}});
 assert.equal(batches,1);assert.equal(drafts,1);assert.equal(result.chapterComplete,true);assert.equal(result.enactmentEnded,false);assert.equal(s.ended,false);assert.equal(s.status,'paused');assert.deepEqual(s.narrativeState.journal,journal);
});
test('material gaps feed the next accepted-state continuation; at most two intermediate checks plus final',async()=>{
 const s=fixture();let batches=0;const phases=[];
 const result=await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>1,checkpoint:async()=>{},executeBatch:async()=>{if(batches===1)assert(s.feedback.some(x=>x.includes('补出实际回报')));batches++;s.round+=12;s.narrativeState.revision++;s.status='paused';s.pauseReason='round_budget';},draft:async({phase})=>{phases.push(phase);return phase==='final'?finished:{needsEnactment:'补出实际回报，不重演',reviewPassed:false,chapterComplete:false,content:''};}});
 assert.equal(batches,4);assert.deepEqual(phases,['intermediate','intermediate','final']);assert.equal(result.chapterComplete,true);assert.equal(s.round,106);assert.equal(s.events[0].id,'kept-58');assert.equal(s.ended,false);
});
test('the author reserve remains usable after the acting deadline aborts the actor controller',async()=>{
 const s=fixture();let clock=1,drafts=0;
 const result=await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>clock,checkpoint:async()=>{},executeBatch:async()=>{clock=100;s.status='interrupted';throw Object.assign(Error('acting deadline'),{code:'native_turn_interrupted'});},draft:async({phase,deadlineAt})=>{drafts++;assert.equal(phase,'final');assert.equal(deadlineAt,150);return finished;}});
 assert.equal(drafts,1);assert.equal(result.enactmentError.code,'native_turn_interrupted');assert.equal(result.chapterComplete,true);assert.equal(s.round,58);assert.equal(s.ended,false);
});
test('an early explicit cancellation or exhausted total deadline never starts another model call',async()=>{
 for(const mode of ['cancel','deadline']){const s=fixture();let clock=1,cancelled=false,drafts=0;const result=await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>clock,isCancelled:()=>cancelled,checkpoint:async()=>{},executeBatch:async()=>{if(mode==='cancel')cancelled=true;else clock=150;s.status='interrupted';},draft:async()=>{drafts++;return finished;}});assert.equal(drafts,0);assert.equal(result.chapterComplete,false);}
});
test('the same accepted prefix is not sent twice when an intermediate author check already used the reserve',async()=>{
 const s=fixture();let clock=1,drafts=0;await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>clock,checkpoint:async()=>{},executeBatch:async()=>{s.round+=12;s.narrativeState.revision++;s.status='paused';s.pauseReason='round_budget';},draft:async()=>{drafts++;clock=120;return {needsEnactment:'仍需下一选择',content:'',chapterComplete:false,reviewPassed:false};}});assert.equal(drafts,1);
});

test('explicit exhausted quota stops both further enactment and reserve author calls',async()=>{
 const s=fixture();let drafts=0;const result=await continueWithProse({session:s,enactmentDeadline:100,totalDeadline:150,now:()=>1,checkpoint:async()=>{},executeBatch:async()=>{s.status='failed';s.error='You’ve hit your usage limit.';},draft:async()=>{drafts++;return finished;}});assert.equal(drafts,0);assert.equal(result.quotaExhausted,true);assert.equal(result.chapterComplete,false);
});
