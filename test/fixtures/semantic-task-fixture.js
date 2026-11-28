'use strict';
// Scripted semantic answers for transport/storage tests. These are test data,
// never a natural-language parser and never evidence of model understanding.
const cases=require('./semantic-task-cases.json');
const {normalizeTaskConstraints}=require('../../src/main/codex-runtime/taskLedger');
function answer({request,resources=[],roster=[],editor={},explicitConstraints={},continuationCandidate=null,explicitContinueFromRunId=null}) {
  const spec=cases[request]||{};
  const continuing=!!continuationCandidate&&(!!explicitContinueFromRunId||spec.continueTask===true);
  const inherited=continuing?continuationCandidate.constraints:{};
  const raw={operation:'unspecified',savePolicy:'read_only',writingMode:'none',wordCountScope:'saved_resources',reviewScope:'observed_resources',
    minBodyCjk:null,maxBodyCjk:null,memoryParticipantCount:null,reviewRequired:false,repairRequired:false,memoryUpdateRequired:false,atomicMemoryWithChapter:false,preserveOriginalMemories:false,prohibitRepetition:false,requiresCompleteEnding:false,
    targetResourceRefs:[],requiredReadResourceRefs:[],reviewTargetResourceRefs:[],deletionResourceRefs:[],reviewSourceKinds:[],...inherited,...spec,...explicitConstraints};
  if(spec.current&&editor.resourceRef)raw.targetResourceRefs=[editor.resourceRef];
  if(spec.current&&editor.resourceRef)raw.reviewTargetResourceRefs=[editor.resourceRef];
  if(raw.operation==='review')raw.reviewRequired=true;
  if(!Object.hasOwn(spec,'savePolicy')&&!Object.hasOwn(explicitConstraints,'savePolicy')&&!continuing)raw.savePolicy=['write','edit','outline'].includes(raw.operation)||raw.memoryUpdateRequired||raw.repairRequired?'project':'read_only';
  if(!Object.hasOwn(spec,'writingMode')&&!Object.hasOwn(explicitConstraints,'writingMode')&&!continuing)raw.writingMode=['write','edit'].includes(raw.operation)?'ordinary':'none';
  if(spec.deleteTarget)raw.deletionResourceRefs=raw.targetResourceRefs;
  if(spec.readKinds)raw.requiredReadResourceRefs=resources.filter(r=>spec.readKinds.includes(r.kind)).map(r=>r.resourceRef);
  const names=spec.participantNames||roster.filter(r=>r.name&&request.includes(r.name)).map(r=>r.name);
  const selected=roster.filter(r=>names.includes(r.name));
  const all=spec.allParticipants===true;
  raw.participants=continuing&&inherited.participantScopeFixed?{selection:'specified',characterRefs:inherited.participantCharacterRefs}
    :{selection:all?'all':selected.length?'specified':'unspecified',characterRefs:all?roster.map(r=>r.resourceRef):selected.map(r=>r.resourceRef)};
  raw.perspective=spec.perspective||{mode:'unspecified',focusCharacterRef:null};
  const focus=spec.focusName?roster.find(r=>r.name===spec.focusName):selected[0];
  if(spec.limited&&focus)raw.perspective={mode:'limited',focusCharacterRef:focus.resourceRef};
  if(continuing&&inherited.narrativePerspective)raw.perspective={...inherited.narrativePerspective};
  raw.missingRequestedSources=[];raw.continueFromRunId=continuing?continuationCandidate.runId:null;raw.reviewAspects=[];
  // Match precisely the wire schema; internal bookkeeping never comes from model output.
  const {enums,booleans,numbers}=require('../../src/main/codex-runtime/taskRequirements');
  const arrays=['targetResourceRefs','requiredReadResourceRefs','deletionResourceRefs','reviewTargetResourceRefs','reviewSourceKinds'];
  const keys=[...Object.keys(enums),...booleans,...numbers,...arrays,'participants','perspective','missingRequestedSources','continueFromRunId','reviewAspects'];
  return Object.fromEntries(keys.map(key=>[key,raw[key]]));
}
function scriptedConstraints(text,skillName,editorContext={}) {
  const raw=answer({request:text,editor:editorContext});
  return normalizeTaskConstraints({...raw,allowResourceDeletion:cases[text]?.deleteTarget===true,wordCountToleranceRatio:0});
}
async function deriveFixtureRequirements(payload) {
  const {deriveRequirements}=require('../../src/main/codex-runtime/taskRequirements');
  const result=await deriveRequirements(payload);
  result.taskConstraints=scriptedConstraints(payload.text,payload.skillName,payload.editorContext);
  result.skillName=payload.skillName||(result.taskConstraints.writingMode==='roleplay'?'mana-character-roleplay':result.taskConstraints.operation==='review'?'mana-consistency-review':undefined);
  return result;
}
async function bindFixtureRequirements(entry,constraints,text) {
  const {intentInput,bindTaskIntent}=require('./legacy-task-intent');
  if(!constraints.intentBinding) {
    const input=await intentInput(entry,text,constraints);
    const raw=answer({request:text,resources:input.descriptors,roster:input.roster,editor:{resourceRef:constraints.targetResourceRefs[0]}});
    Object.assign(constraints,bindTaskIntent(constraints,raw,{text,descriptors:input.descriptors,unavailable:input.unavailable,modelId:'scripted-fixture'}));
  }
  return require('../../src/main/codex-runtime/taskRequirements').bindRequirements(entry,constraints);
}
module.exports={answer,scriptedConstraints,deriveFixtureRequirements,bindFixtureRequirements,cases};
