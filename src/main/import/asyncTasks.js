'use strict';

function abortReason(signal) {
  return signal.reason || new DOMException('aborted', 'AbortError');
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function normalizeConcurrency(limit) {
  return Math.max(1, Math.min(6, Math.floor(Number(limit) || 3)));
}

async function runLimited(tasks, limit, signal) {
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
  await Promise.all(Array.from({ length: Math.min(tasks.length, normalizeConcurrency(limit)) }, worker));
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
function boundedProvider(provider, limit) {
  const concurrency = normalizeConcurrency(limit);
  const queue = [];
  let active = 0;

  function pump() {
    while (active < concurrency && queue.length) {
      const { request, resolve, reject, onAbort } = queue.shift();
      request.abortSignal?.removeEventListener('abort', onAbort);
      active++;
      Promise.resolve()
        .then(() => {
          assertNotAborted(request.abortSignal);
          return provider.sendMessage(request);
        })
        .then(resolve, reject)
        .finally(() => {
          active--;
          pump();
        });
    }
  }

  const scoped = Object.create(provider);
  scoped.sendMessage = request => new Promise((resolve, reject) => {
    const signal = request.abortSignal;
    // An already aborted signal won't fire another event while waiting.
    assertNotAborted(signal);
    const job = { request, resolve, reject, onAbort };
    function onAbort() {
      const index = queue.indexOf(job);
      if (index < 0) return;
      queue.splice(index, 1);
      reject(abortReason(signal));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    queue.push(job);
    pump();
  });
  return scoped;
}

module.exports = { normalizeConcurrency, boundedProvider, runLimited, retry, assertNotAborted };
