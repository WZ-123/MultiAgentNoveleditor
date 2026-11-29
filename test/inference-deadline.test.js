'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const policy=require('../src/main/codex-runtime/inferencePolicy');
const {strictObject,arrayOf}=require('../src/main/codex-runtime/structuredOutputSchema');
const roleplayProtocol=require('../src/main/codex-runtime/roleplayProtocol');

test('structured output schemas are strict, fresh, and shared with roleplay protocol',()=>{
  const properties={zeta:{type:'string'},alpha:{type:'integer'}};
  const schema=strictObject(properties);
  assert.equal(schema.type,'object');
  assert.deepEqual(Object.keys(schema),['type','properties','required','additionalProperties']);
  assert.equal(schema.properties,properties);
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.required,['zeta','alpha']);
  const next=strictObject(properties);
  assert.notEqual(next,schema);
  assert.notEqual(next.required,schema.required);
  const items={type:'string'};
  const arraySchema=arrayOf(items);
  assert.equal(arraySchema.type,'array');
  assert.deepEqual(Object.keys(arraySchema),['type','items']);
  assert.equal(arraySchema.items,items);
  assert.equal(roleplayProtocol.object,strictObject);
  assert.equal(roleplayProtocol.array,arrayOf);
});

test('structured output schema helpers have no duplicate implementations',()=>{
  const groups=require('../scripts/check-architecture').duplicateFunctions();
  for(const group of groups){
    assert.equal(group.some(({file,name})=>file==='src/main/codex-runtime/structuredOutputSchema.js'&&(name==='strictObject'||name==='arrayOf')),false);
  }
});
test('new custom-provider tasks leave the single retry to the host without redefining reserved subscription providers',async()=>{
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService'),service={},base={connection:{kind:'api',templateId:'kimi-coding',name:'fixture',baseUrl:'https://api.kimi.com/coding/v1',auth:{mode:'bearer'}},model:{id:'k3.1-pro'}};
 for(const version of [undefined,1]){
  const config=await CodexSessionService.prototype._threadConfig.call(service,{...base,taskReasoningPolicy:version},null,'fixture',{includeMcp:false,disableAgents:true});
  assert.equal(config.model_providers.mana_responses.request_max_retries,version===1?0:1);assert.equal(config.model_providers.mana_responses.stream_max_retries,version===1?0:1);
 }
 const subscription=await CodexSessionService.prototype._threadConfig.call(service,{connection:{kind:'codexSubscription'},model:{id:'gpt-6.1-sol'},taskReasoningPolicy:1},null,'fixture',{includeMcp:false,disableAgents:true});assert.equal(subscription.model_provider,'openai');assert(!subscription.model_providers,'reserved native provider must not be replaced by an invented override');
});
test('prompt output contract validates all supported constraints before callbacks and repairs within the same identity',async()=>{
 const contract=require('../src/main/codex-runtime/structuredOutputSchema'),{CodexSessionService}=require('../src/main/codex-runtime/codexSessionService'),{EventEmitter}=require('node:events');
 const schema={type:'object',properties:{ref:{type:'string',enum:['legal']},count:{type:'integer',minimum:0,maximum:2},list:{type:'array',minItems:1,maxItems:2,items:{type:'string',pattern:'^c[0-9]+$',minLength:2,maxLength:3}}},required:['ref','count','list'],additionalProperties:false},valid={ref:'legal',count:1,list:['c1']},route={connection:{kind:'api'},model:{id:'fixture'},outputSchemaPolicy:2};
 assert.equal(contract.forRoute(schema,route),undefined);assert.equal(contract.promptMode(schema,route),true);assert.deepEqual(contract.shapeErrors(valid,schema),[]);
 for(const bad of [{...valid,ref:'foreign'},{...valid,count:-1},{...valid,count:3},{...valid,count:1.5},{...valid,list:[]},{...valid,list:['bad']},{...valid,list:['c123']},{...valid,extra:1},{ref:'legal',count:1}])assert(contract.shapeErrors(bad,schema).length);
 const unsupported={...schema,allOf:[]};assert.equal(contract.forRoute(unsupported,route),unsupported);assert.equal(contract.promptMode(unsupported,route),false);
 let turns=0,validated=0,threads=0;const inputs=[];
 const service=Object.assign(new EventEmitter(),{identityRuntime:true,activeRuns:new Map(),runRecords:new Map(),oneShotTimeoutMs:1000,async _startThread(){threads++;return 'same-thread';},async archiveThread(){},_finishRun(id){this.activeRuns.delete(id);},async _startBoundNativeTurn(current,payload){assert(!Object.hasOwn(payload,'outputSchema'));inputs.push(payload.input);const text=['not JSON',JSON.stringify({...valid,ref:'foreign'}),JSON.stringify(valid)][turns++];setImmediate(()=>{current.text=text;this.emit('event',{runId:current.runId,type:'turn_completed'});});return {turn:{id:'turn'+turns}};}});
 const output=await CodexSessionService.prototype.runOneShot.call(service,{text:'fixture',outputSchema:schema,route,readOnly:true,isolatedIdentity:true,maxTurns:3,identityDialogue:async response=>{validated++;assert.deepEqual(JSON.parse(response.text),valid);return null;}});
 assert.deepEqual(JSON.parse(output.text),valid);assert.equal(turns,3);assert.equal(threads,1);assert.equal(validated,1);assert(JSON.stringify(inputs[0]).includes('outputContract'));assert(JSON.stringify(inputs[1]).includes('invalid JSON'));assert(JSON.stringify(inputs[2]).includes('allowedValues'));
});
test('stable wire schema preserves semantic enums and original reference validation',async()=>{
 const {forRoute}=require('../src/main/codex-runtime/structuredOutputSchema'),{validateShape}=require('../src/main/codex-runtime/roleplayProtocol');
 const schema=id=>({type:'object',properties:{ref:{type:'string',enum:[id]},decision:{type:'string',enum:['accept','reject']}},required:['ref','decision'],additionalProperties:false});
 const a='event:12345678-1234-1234-1234-123456789abc',b='event:87654321-4321-4321-4321-cba987654321',original=schema(a),before=structuredClone(original),route={outputSchemaPolicy:1};
 assert.deepEqual(forRoute(original,route),forRoute(schema(b),route));assert.deepEqual(original,before);assert.equal(forRoute(original,{}),original);
 assert.deepEqual(forRoute(original,route).properties.decision.enum,['accept','reject']);
 assert.doesNotThrow(()=>validateShape({ref:b,decision:'accept'},forRoute(original,route)));
 assert.throws(()=>validateShape({ref:b,decision:'accept'},original));assert.throws(()=>validateShape({ref:a,decision:'invent'},forRoute(original,route)));
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService'),{EventEmitter}=require('node:events');let sent;
 const service=Object.assign(new EventEmitter(),{identityRuntime:true,activeRuns:new Map(),runRecords:new Map(),oneShotTimeoutMs:1000,async _startThread(){return 'thread';},async archiveThread(){},_finishRun(id){this.activeRuns.delete(id);},async _startBoundNativeTurn(current,payload){sent=payload.outputSchema;setImmediate(()=>{current.text=JSON.stringify({ref:b,decision:'accept'});this.emit('event',{runId:current.runId,type:'turn_completed'});});return {turn:{id:'turn'}};}});
 const result=await CodexSessionService.prototype.runOneShot.call(service,{text:'fixture',outputSchema:original,route:{...route,connection:{kind:'api'},model:{id:'fixture'}},readOnly:true,isolatedIdentity:true});
 assert.deepEqual(sent,forRoute(original,route));assert.throws(()=>validateShape(JSON.parse(result.text),original));assert.deepEqual(original,before);
 let turns=0,validated=0;const inputs=[];
 service._startBoundNativeTurn=async function(current,payload){inputs.push(payload.input);const ref=++turns===1?b:a;setImmediate(()=>{current.text=JSON.stringify({ref,decision:'accept'});this.emit('event',{runId:current.runId,type:'turn_completed'});});return {turn:{id:'turn'+turns}};};
 const corrected=await CodexSessionService.prototype.runOneShot.call(service,{text:'same isolated identity',outputSchema:original,route:{...route,connection:{kind:'api'},model:{id:'fixture'}},readOnly:true,isolatedIdentity:true,maxTurns:2,identityDialogue:async output=>{validated++;validateShape(JSON.parse(output.text),original);return null;}});
 assert.equal(JSON.parse(corrected.text).ref,a);assert.equal(turns,2);assert.equal(validated,1,'invalid reference must not reach the semantic callback');assert(JSON.stringify(inputs[0]).includes('outputReferenceConstraints'));assert(JSON.stringify(inputs[1]).includes('validationErrors'));assert.deepEqual(original,before);
 turns=0;await assert.rejects(CodexSessionService.prototype.runOneShot.call(service,{text:'bounded repair',outputSchema:original,route:{...route,connection:{kind:'api'},model:{id:'fixture'}},readOnly:true,isolatedIdentity:true,maxTurns:1,identityDialogue:async()=>{throw Error('must not run');}}),{code:'identity_validation_budget'});assert.equal(turns,1);
});
test('deadline covers a request that never starts and rejects its late response',async()=>{
 let signal,resolve;const promise=policy.boundedCall(s=>{signal=s;return new Promise(r=>{resolve=r;});},{timeoutMs:20});await assert.rejects(promise,{code:'turn_timeout'});assert(signal.aborted);resolve('late');
});
test('user cancellation does not retry and transient errors retry once within one deadline',async()=>{
 const controller=new AbortController();let calls=0;const pending=policy.boundedCall(()=>{calls++;controller.abort();return new Promise(()=>{});},{abortSignal:controller.signal,timeoutMs:200,retryTransient:true});await assert.rejects(pending,{code:'turn_interrupted'});assert.equal(calls,1);
 calls=0;assert.equal(await policy.boundedCall(()=>{if(++calls===1)throw Object.assign(Error('reset'),{code:'ECONNRESET'});return 'ok';},{timeoutMs:200,retryTransient:true}),'ok');assert.equal(calls,2);
});
test('explicit exhausted quota is distinct from rate limits, timeouts and content failures',()=>{
 assert.equal(policy.classify({code:'insufficient_quota'}),'quota');assert.equal(policy.classify({status:429,code:'rate_limit_exceeded'}),'rate_limit');assert.equal(policy.classify({code:'turn_timeout'}),'timeout');assert.equal(policy.classify(Error('incorrect actor knowledge')),'other');
});
test('dialogue and a route handoff share the original task deadline',async()=>{
 const end=Date.now()+30;let done=0;await assert.rejects(policy.boundedCall(async(signal,deadline)=>{assert.equal(deadline,end);await new Promise(r=>setTimeout(r,20));done++;return policy.boundedCall(()=>new Promise(()=>{}),{abortSignal:signal,timeoutMs:100,deadlineAt:end});},{timeoutMs:100,deadlineAt:end}),{code:'turn_timeout'});assert.equal(done,1);
});
test('native separate token usage reaches one-shot results; absent usage stays unknown',async()=>{
 const {CodexSessionService,projectNotification}=require('../src/main/codex-runtime/codexSessionService'),{EventEmitter}=require('node:events');
 const usage={last:{inputTokens:1611,cachedInputTokens:0,outputTokens:14576,reasoningOutputTokens:12187,totalTokens:16187},total:{inputTokens:1611,cachedInputTokens:0,outputTokens:14576,reasoningOutputTokens:12187,totalTokens:16187}};
 const run={runId:'r',threadId:'thread',turnId:'turn'},event=projectNotification({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',tokenUsage:usage}},run);assert.equal(event.type,'token_usage');assert.deepEqual(event.usage,usage);assert.deepEqual(projectNotification({method:'turn/completed',params:{turn:{status:'completed'}}},{...run,lastUsage:usage}).usage,usage);assert.equal(projectNotification({method:'turn/completed',params:{turn:{status:'completed'}}},run).usage,null);
 for(const reported of [usage,null]){
  const service=Object.assign(new EventEmitter(),{identityRuntime:true,activeRuns:new Map(),runRecords:new Map(),oneShotTimeoutMs:1000,async _startThread(){return 'thread';},async archiveThread(){},_finishRun(id){this.activeRuns.delete(id);},async _startBoundNativeTurn(current){setImmediate(()=>{current.text='{}';if(reported)this.emit('event',{runId:current.runId,type:'token_usage',usage:reported});this.emit('event',{runId:current.runId,type:'turn_completed'});});return {turn:{id:'turn'}};}});
  const output=await CodexSessionService.prototype.runOneShot.call(service,{text:'isolated usage',route:{connection:{kind:'api'},model:{id:'fixture'}},readOnly:true,isolatedIdentity:true});assert.deepEqual(output.usage,reported);
 }
});
test('task reasoning uses low for extraction and scheduling, high for semantics and prose, without inventing Kimi medium',async()=>{
 const policy=require('../src/main/codex-runtime/taskInferencePolicy');
 const base={connection:{kind:'api',templateId:'kimi-coding',baseUrl:'https://api.kimi.com/coding/v1'},model:{id:'k3.1-pro',capabilities:{reasoningEfforts:['low','high','max']}},reasoningEffort:'high',taskReasoningPolicy:1,fingerprint:'same-provider-and-credential'};
 for(const purpose of ['roleplay_requirements','roleplay_setup','roleplay_setup_personal']){const r=policy.resolve(base,{purpose});assert.equal(r.reasoningEffort,'low');assert.equal(r.runtimeFingerprint,base.fingerprint);assert.notEqual(r.fingerprint,base.fingerprint);assert.deepEqual(base.model,r.model);}
 assert.equal(policy.resolve(base,{purpose:'roleplay_director',taskPhase:'prepare'}).reasoningEffort,'low');
 for(const purpose of ['roleplay_director','roleplay_actor','roleplay_resolution_review','roleplay_author','writing_candidate_review'])assert.equal(policy.resolve(base,{purpose}).reasoningEffort,'high');
 const legacy={...base,taskReasoningPolicy:undefined,reasoningEffort:'max'};assert.equal(policy.resolve(legacy,{purpose:'roleplay_requirements'}),legacy);
 const sub={...base,connection:{kind:'codexSubscription'},reasoningEffort:'medium'};assert.equal(policy.resolve(sub,{purpose:'roleplay_requirements'}),sub);
 const supported={...base,model:{capabilities:{reasoningEfforts:['medium','max']}}};assert.equal(policy.resolve(supported,{purpose:'roleplay_requirements'}).reasoningEffort,'medium');
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');const marker={};
 const service={processManager:{},routeFingerprint:base.fingerprint,activeRuns:new Map([['other',{}]]),async _initializeProcessClient(){return marker;}};
 assert.equal(await CodexSessionService.prototype._ensureProcessNow.call(service,policy.resolve(base,{purpose:'roleplay_requirements'})),marker,'effort alone must not restart or interrupt another active identity');
});

test('native textual overload is transient, never quota, and retries only once',async()=>{
 const error=Error('rate limit exceeded: The engine is currently overloaded, please try again later');assert.equal(policy.classify(error),'rate_limit');assert.equal(policy.classify(Error('The engine is currently overloaded')),'transient');
 let calls=0;await assert.rejects(policy.boundedCall(()=>{calls++;throw error;},{timeoutMs:200,retryTransient:true}),/overloaded/);assert.equal(calls,2);
});
test('one-shot owns retries outside delegated identities, including v7 reviews',async()=>{
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService'),{EventEmitter}=require('node:events');
 const route={connection:{kind:'api'},model:{id:'fixture'},taskReasoningPolicy:1};let calls=0;const identity=Object.assign(new EventEmitter(),{identityRuntime:true,activeRuns:new Map(),runRecords:new Map(),oneShotTimeoutMs:500,async _startThread(){calls++;throw Error('rate limit exceeded: The engine is currently overloaded, please try again later');},async archiveThread(){},_finishRun(){}});
 await assert.rejects(CodexSessionService.prototype.runOneShot.call(identity,{text:'review',readOnly:true,isolatedIdentity:true,route}),/overloaded/);assert.equal(calls,2);
 calls=0;await assert.rejects(CodexSessionService.prototype.runOneShot.call(identity,{text:'delegated',readOnly:true,isolatedIdentity:true,route,retryTransient:false}),/overloaded/);assert.equal(calls,1);
});
test('one slow review attempt retries in a fresh local signal within the unchanged total deadline',async()=>{const policy=require('../src/main/codex-runtime/inferencePolicy');let attempts=0,first,firstEnd,lastEnd;const deadline=Date.now()+1000;const result=await policy.boundedCall(async(signal,end)=>{attempts++;if(attempts===1){first=signal;firstEnd=end;return new Promise(()=>{});}lastEnd=end;assert(first.aborted);assert.notEqual(signal,first);return 'reviewed-same-candidate';},{timeoutMs:200,deadlineAt:deadline,attemptTimeoutMs:20,retryTransient:true});assert.equal(result,'reviewed-same-candidate');assert.equal(attempts,2);assert(lastEnd<=deadline);assert(firstEnd<deadline);});
test('attempt timeout retry is bounded to one and user cancellation never retries',async()=>{const policy=require('../src/main/codex-runtime/inferencePolicy');let attempts=0;await assert.rejects(policy.boundedCall(()=>{attempts++;return new Promise(()=>{});},{timeoutMs:200,attemptTimeoutMs:10,retryTransient:true}),{code:'turn_timeout'});assert.equal(attempts,2);const controller=new AbortController();attempts=0;setTimeout(()=>controller.abort(),5);await assert.rejects(policy.boundedCall(()=>{attempts++;return new Promise(()=>{});},{timeoutMs:200,attemptTimeoutMs:50,retryTransient:true,abortSignal:controller.signal}),{code:'turn_interrupted'});assert.equal(attempts,1);});
test('an aborted first attempt cannot replace the second result with late output',async()=>{const policy=require('../src/main/codex-runtime/inferencePolicy');let late;const firstResult=new Promise(resolve=>{late=resolve;});let attempts=0;const result=await policy.boundedCall(signal=>{attempts++;if(attempts===1){signal.addEventListener('abort',()=>late('late-stale'));return firstResult;}return Promise.resolve('current');},{timeoutMs:200,attemptTimeoutMs:10,retryTransient:true});assert.equal(attempts,2);assert.equal(result,'current');});
test('provider model capacity is transient and never mistaken for exhausted quota',()=>{const {classify}=require('../src/main/codex-runtime/inferencePolicy');assert.equal(classify(new Error('Selected model is at capacity. Please try a different model.')),'transient');});

test('explicit native usage exhaustion is quota and is never retried as overload',async()=>{
 const error=new Error('You’ve hit your usage limit. Visit settings to purchase more credits or try again at Nov 2nd, 2026 1:59 PM.');
 assert.equal(policy.classify(error),'quota');let calls=0;await assert.rejects(policy.boundedCall(async()=>{calls++;throw error;},{timeoutMs:1000,retryTransient:true}),/usage limit/);assert.equal(calls,1);
});
