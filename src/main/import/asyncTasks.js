'use strict';
function assertNotAborted(signal) { if (signal?.aborted) throw signal.reason || new DOMException('aborted', 'AbortError'); }
async function runLimited(tasks, limit = 3, signal) {
  const results = new Array(tasks.length);
  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      assertNotAborted(signal);
      const index = cursor++;
      results[index] = await tasks[index]();
      assertNotAborted(signal);
    }
  }
  await Promise.all(Array.from({ length: Math.min(tasks.length, Math.max(1, Math.min(6, Number(limit) || 3))) }, worker));
  return results;
}
async function retry(operation, attempts = 2, _label, signal) {
  let failure;
  for (let index = 0; index < attempts; index++) {
    assertNotAborted(signal);
    try { return await operation(); } catch (error) { failure = error; assertNotAborted(signal); }
  }
  throw failure;
}
// Nested style workers share the same native-call budget as other domains.
function boundedProvider(provider,limit=3){
 const concurrency=Math.max(1,Math.min(6,Math.floor(Number(limit)||3))),queue=[];let active=0;
 function pump(){while(active<concurrency&&queue.length){const job=queue.shift();job.request.abortSignal?.removeEventListener('abort',job.onAbort);if(job.request.abortSignal?.aborted){job.reject(job.request.abortSignal.reason||new DOMException('aborted','AbortError'));continue;}active++;Promise.resolve().then(()=>{assertNotAborted(job.request.abortSignal);return provider.sendMessage(job.request);}).then(job.resolve,job.reject).finally(()=>{active--;pump();});}}
 const scoped=Object.create(provider);scoped.sendMessage=request=>new Promise((resolve,reject)=>{const job={request,resolve,reject};job.onAbort=()=>{const at=queue.indexOf(job);if(at>=0){queue.splice(at,1);reject(request.abortSignal.reason||new DOMException('aborted','AbortError'));pump();}};queue.push(job);request.abortSignal?.addEventListener('abort',job.onAbort,{once:true});pump();});return scoped;
}
module.exports = { boundedProvider, runLimited, retry, assertNotAborted };
