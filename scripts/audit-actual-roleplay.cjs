'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(process.argv[2]),read=file=>JSON.parse(fs.readFileSync(path.join(dir,file),'utf8'));
const receipt=read('result.json'),initial=read('initial-session.json'),s=read(fs.existsSync(path.join(dir,'session.json'))?'session.json':'checkpoint.json');
assert.equal(receipt.experiment.injectedRecords,false);
const directories=[];function ancestry(at){const r=JSON.parse(fs.readFileSync(path.join(at,'result.json')));assert.equal(r.experiment.injectedRecords,false);if(r.experiment.resumedFrom){const previous=path.resolve(r.experiment.resumedFrom);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(at,'initial-session.json'))),JSON.parse(fs.readFileSync(path.join(previous,'session.json'))),'resumed checkpoint was altered');ancestry(previous);}else{const first=JSON.parse(fs.readFileSync(path.join(at,'initial-session.json')));assert.equal(first.events.length,0);assert.equal(first.perceptions.length,0);assert.equal(first.rounds.length,0);assert(!first.outputs.setup);assert(!first.automaticPlan);}directories.push(at);}ancestry(dir);
const actualTexts=new Set();
for(const location of directories)for(const call of JSON.parse(fs.readFileSync(path.join(location,'result.json'))).calls){
 const read=file=>JSON.parse(fs.readFileSync(path.join(location,file),'utf8'));
 if(call.purpose==='roleplay_actor'){
  assert(call.isolatedIdentity&&call.readOnly,'actor must be isolated/read-only');const input=JSON.parse(read('call-'+call.number+'-input.json').text);assert(input.self?.handle);assert(!input.context&&!input.request&&!input.referenceContext,'actor received global envelope');
  const f='call-'+call.number+'-output.json';if(fs.existsSync(path.join(location,f)))for(const step of JSON.parse(read(f).text).steps)actualTexts.add(step.text);
 }
}
let rounds=0,proposals=0,speeches=0;const actors=new Set();
for(const t of s.theatres||[]){
 assert(!t.session.archiveOrigin,'source replay marker in actual theatre');
 const threadKeys=new Map();for(const c of t.session.calls)if(c.threadId){if(!threadKeys.has(c.threadId))threadKeys.set(c.threadId,new Set());threadKeys.get(c.threadId).add(c.key);}assert([...threadKeys.values()].every(keys=>keys.size===1),'different identities shared a thread');
 const steps=new Map();
 for(const r of t.session.rounds){rounds++;for(const [ref,p]of Object.entries(r.proposals||{})){actors.add(ref);proposals++;for(const step of p.steps){steps.set(step.id,{step,p});assert(actualTexts.has(step.text),'proposal lacks actual model response');}}}
 for(const e of t.session.events){assert(!/^f\d+$/u.test(e.id),'canonical synopsis row used as event');if(e.origin==='speech'&&e.occurred){const source=steps.get(e.sourceStepId);assert(source,'speech lacks actual step');assert.equal(e.sourceProposalId,source.p.proposalId);assert(e.description.includes(source.step.text),'recorder speech changed');speeches++;}}
}
assert(receipt.generationRequests.every(g=>g.model==='gpt-6-luna'&&g.effort==='max'),'model/effort substitution');
const complete=s.status==='ready'&&s.postwrite?.phase==='completed'&&(s.theatres||[]).every(t=>t.status==='fragment_ready')&&actors.size>=2;
const report={provenanceChecksPassed:true,complete,status:s.status,phase:s.phase,rounds,proposals,speeches,actors:[...actors],actualModelCalls:directories.reduce((n,d)=>n+JSON.parse(fs.readFileSync(path.join(d,'result.json'))).generationRequests.length,0),checkpointBatches:directories.length,notLiteraryQualityProof:true};
fs.writeFileSync(path.join(dir,'provenance-audit.json'),JSON.stringify(report,null,2));console.log(report);
