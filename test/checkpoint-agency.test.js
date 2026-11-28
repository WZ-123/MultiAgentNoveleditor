'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const narrative=require('../src/main/codex-runtime/narrativeState');
const {fork}=require('./checkpoint-read-repair.cjs');
const runtime=path.resolve(__dirname,'../src/main/codex-runtime');
function fixture(){
 const s={id:'accepted-before-agency',novelId:'novel',protocolVersion:7,actionBeatsVersion:1,generation:2,round:1,revision:4,participants:[],initialNarrativeParticipants:[],sources:[],context:{actors:[],sharedSources:[]},taskConstraints:{narrativePerspective:{mode:'omniscient'},minBodyCjk:4100,maxBodyCjk:6200},rounds:[],events:[],perceptions:[],feedback:[],instructionVersion:'old-frozen-prompt',instructionSnapshot:{actor:'old frozen actor prompt'},outputs:{pending:'unaccepted cached answer'},outputBindings:{pending:'old input'},candidate:{notAccepted:true}};
 s.narrativeState=narrative.create(s);
 const event={id:'accepted-event',origin:'speech',kind:'statement',occurred:true,round:1,description:'信尚未送到。'};
 const first=narrative.prepare(s,{key:'resolve:1:0',round:1,batch:{events:[event],perceptions:[]}});s.narrativeState=narrative.project(s,first);s.events=first.batch.events;s.rounds=[{number:1,resolved:true,proposals:{}}];
 const preparation=narrative.prepare(s,{key:'prepare:2',round:2,batch:{events:[{id:'accepted-time',origin:'environment',kind:'observation',occurred:true,round:2,description:'约定时刻已经过去。'}],perceptions:[]}});s.narrativeState=narrative.project(s,preparation);s.events.push(...preparation.batch.events);s.rounds.push({number:2,prepared:true,active:['character:a'],directions:[],directorDecision:'autonomous',proposals:{'character:a':{proposalId:'NOT_ACCEPTED',steps:[{kind:'act',text:'尚未核验的离开'}]}}});
 return s;
}
function manifest(extra={}){return {from:narrative.implementationHash,to:narrative.implementationHash,files:{},actionBeatsVersion:1,...extra};}
test('explicit agency continuation preserves accepted preparation and drops only unpublished choices',()=>{
 const prior=fixture(),original=structuredClone(prior),s=fork(prior,{authorized:true,sourceDirectory:runtime,ownerRunId:'new-authorized-run',repairManifest:manifest({agencyVersion:1})});
 assert.deepEqual(prior,original);assert.equal(s.round,1);assert.equal(s.agencyVersion,1);assert.notEqual(s.id,prior.id);assert.equal(s.ownerRunId,'new-authorized-run');
 assert.deepEqual(s.events,prior.events);assert.deepEqual(s.perceptions,prior.perceptions);assert.deepEqual(s.narrativeState.journal,prior.narrativeState.journal);assert.equal(s.narrativeState.revision,2);
 assert.equal(s.rounds[1].prepared,true);assert.deepEqual(s.rounds[1].active,['character:a']);assert.deepEqual(s.rounds[1].proposals,{});assert(!JSON.stringify(s).includes('NOT_ACCEPTED'));
 assert.deepEqual(s.outputs,{});assert.deepEqual(s.outputBindings,{});assert.equal(s.candidate,null);assert.notEqual(s.instructionVersion,prior.instructionVersion);assert(s.instructionSnapshot.actor.includes('decision'));
 assert.equal(s.checkpointRepair.kind,'explicit-user-agency-repair');assert.equal(s.checkpointRepair.previousAgencyVersion,null);assert.equal(s.checkpointRepair.replayEquivalent,true);
 const rebuilt=narrative.rebuild(s);assert.deepEqual(rebuilt,s.narrativeState);
});
test('an action repair without an explicit agency version does not silently activate new actor decisions',()=>{
 const prior=fixture(),s=fork(prior,{authorized:true,sourceDirectory:runtime,ownerRunId:'action-only',repairManifest:manifest()});assert.equal(s.agencyVersion,undefined);assert(!s.instructionSnapshot.actor.includes('【当前选择记录】'));assert.equal(s.checkpointRepair.kind,'explicit-user-action-beat-repair');
});
test('unsupported or unrequested agency upgrades are rejected',()=>{
 for(const options of [{authorized:false,repairManifest:manifest({agencyVersion:1})},{authorized:true,repairManifest:manifest({agencyVersion:999})},{authorized:true,repairManifest:{...manifest({agencyVersion:1}),actionBeatsVersion:undefined}}])assert.throws(()=>fork(fixture(),{sourceDirectory:runtime,ownerRunId:'invalid',...options}));
});
