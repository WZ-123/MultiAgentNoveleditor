'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(process.argv[2]),out=path.dirname(dir),root=path.resolve(__dirname,'..');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),latest=read(path.join(dir,fs.existsSync(path.join(dir,'session.json'))?'session.json':'checkpoint.json')).theatres[0].session;
const before=read(path.join(root,'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24/batch-2/session.json')).theatres[0].session;
for(const key of ['events','perceptions','rounds'])assert.deepEqual(latest[key].filter(v=>(v.round??v.number)<=21),before[key].filter(v=>(v.round??v.number)<=21),key+' changed before correction');
const after32=read(path.join(out,'batch-3/session.json')).theatres[0].session;
for(const key of ['events','perceptions','rounds'])assert.deepEqual(latest[key].filter(v=>(v.round??v.number)<=32),after32[key].filter(v=>(v.round??v.number)<=32),key+' changed after director citation failure');
const directories=[];function ancestry(at){const r=read(path.join(at,'result.json'));if(r.experiment.resumedFrom)ancestry(r.experiment.resumedFrom);directories.push(at);}ancestry(dir);
let originalPacket,correctedPacket;for(const d of directories){const receipt=read(path.join(d,'result.json'));assert(receipt.generationRequests.every(g=>g.model==='gpt-6-luna'&&g.effort==='max'));for(const c of receipt.calls){if(c.purpose!=='roleplay_actor')continue;const p=JSON.parse(read(path.join(d,'call-'+c.number+'-input.json')).text);if(p.currentSituation.round===22){if(p.localCorrection)correctedPacket=p;else originalPacket=p;}}}
const {localCorrection,...visiblePacket}=correctedPacket;assert.deepEqual(visiblePacket,originalPacket,'repair changed actor visibility');
const round=latest.rounds.find(r=>r.number===22),job=round.actorRepairs.find(j=>j.status==='completed'),record=job.actors[0];assert.deepEqual(record.previousProposal,before.rounds.find(r=>r.number===22).proposals[record.ref]);assert.deepEqual(localCorrection.previousProposal,record.previousProposal);
assert.equal(round.proposals[record.ref].proposalId,record.correctedProposal.proposalId);
const rejected=new Set(record.previousProposal.steps.map(s=>s.id));assert(!latest.events.some(e=>rejected.has(e.sourceStepId)),'rejected step published');assert(round.resolved);assert(round.resolutionReviews.at(-1).decision==='ready');
const report={passed:true,preservedRounds:'0-21 and 0-32 byte-structure equal',sameActorVisibility:true,rejectedDraftRetained:true,rejectedStepsPublished:false,round22RereviewPassed:true,route:record.routing,allAncestralGenerationModel:'gpt-6-luna',allAncestralGenerationEffort:'max',chapterStatus:read(path.join(dir,'session.json')).status};
fs.writeFileSync(path.join(out,'local-repair-audit.json'),JSON.stringify(report,null,2));console.log(report);
