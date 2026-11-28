'use strict';
// Builds a reviewable migration receipt; never modifies the old checkpoint,
// approved project resources, or any accepted event. Run after code is frozen.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),[checkpointArg,frozenArg,outArg]=process.argv.slice(2);
assert(checkpointArg&&frozenArg&&outArg,'usage: node scripts/prepare-agency-continuation.js CHECKPOINT_JSON FROZEN_RUNTIME_DIR NEW_OUTPUT_DIR');
const checkpoint=path.resolve(checkpointArg),frozen=path.resolve(frozenArg),out=path.resolve(outArg),currentDir=path.join(root,'src/main/codex-runtime');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),originalBytes=fs.readFileSync(checkpoint),prior=JSON.parse(originalBytes);
const old=require(path.join(frozen,'narrativeState.js')),current=require(path.join(currentDir,'narrativeState.js'));old.assertCompatible(prior.narrativeState);
const names=[...new Set([...fs.readdirSync(frozen),...fs.readdirSync(currentDir)].filter(name=>name.endsWith('.js')))].sort();
const fileHash=(dir,name)=>fs.existsSync(path.join(dir,name))?hash(fs.readFileSync(path.join(dir,name))):null;
const files=Object.fromEntries(names.map(name=>[name,{before:fileHash(frozen,name),after:fileHash(currentDir,name)}]));assert(Object.values(files).every(pair=>pair.after!==null),'continuation manifest cannot silently remove old runtime modules');
const manifest={from:old.implementationHash,to:current.implementationHash,files,actionBeatsVersion:1,agencyVersion:1,authorization:'用户明确要求先修复人物自主行为并通过小场景验证，再从现有58轮继续第81回；不重演已接受记录。',writerFeedback:'从已接受'+prior.round+'轮及其已经核验的下一轮准备接续。保留全部既有事实和人物知识；不重演，不让尚未核验的旧提案成为事实。人物可依性格和利益自行接办、拒绝、尝试、改意或结束等待，不能把未知结果理解为禁止选择。根据实际后果继续，积累足以承载完整第81回的情节后统一成文；保留原4100至6200汉字范围，不以重复问询、光影或解释凑数。'};
const next=require('../test/checkpoint-read-repair.cjs').fork(prior,{authorized:true,sourceDirectory:frozen,ownerRunId:'agency-continuation-preview',repairManifest:manifest});
assert.deepEqual(next.events,prior.events);assert.deepEqual(next.perceptions,prior.perceptions);assert.deepEqual(next.narrativeState.journal,prior.narrativeState.journal);assert.equal(next.round,prior.round);const rebuilt=current.rebuild(next);const preservedHistoricalPerspective=structuredClone(next.narrativeState.narration.perspective);rebuilt.narration.perspective=preservedHistoricalPerspective;assert.deepEqual(next.narrativeState,rebuilt);
const prepKey='prepare:'+(prior.round+1),acceptedPreparation=prior.narrativeState.journal.some(j=>j.key===prepKey);if(acceptedPreparation){const pending=next.rounds.find(r=>r.number===prior.round+1);assert(pending?.prepared);assert.deepEqual(pending.proposals,{});}
assert.equal(hash(fs.readFileSync(checkpoint)),hash(originalBytes));
const receipt={sourceCheckpoint:checkpoint,sourceCheckpointHash:hash(originalBytes),frozenRuntime:frozen,acceptedRounds:next.round,acceptedEvents:next.events.length,stateRevision:next.narrativeState.revision,acceptedPreparation:acceptedPreparation?prepKey:null,unacceptedProposalsDiscarded:true,acceptedPrefixUnchanged:true,rebuildEquivalent:true,preservedHistoricalPerspective,agencyVersion:next.agencyVersion,from:manifest.from,to:manifest.to,instructionVersion:next.instructionVersion,formalWrite:false,liveRunStarted:false};
fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'agency-repair-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(out,'agency-fork-preview.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(receipt,null,2));
