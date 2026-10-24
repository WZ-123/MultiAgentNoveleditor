'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ImportSagaService } = require('../src/main/import/importSaga');
const { ImportRunStore } = require('../src/main/import/importRunStore');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-analysis-deadline-'));
  const staged = new Map(); let n = 0;
  const staging = { createStagingProject: async () => { const importId = 'fixture-' + ++n; staged.set(importId, {}); return { importId }; }, getStagingProject: async (id) => staged.get(id) };
  const store = new ImportRunStore({ root: path.join(root, 'runs') });
  const create = (analyzer) => new ImportSagaService({ store, staging, analyzer, stagingRoot: path.join(root, 'staging'), deadlines: { analyze: 100 } });
  const start = (service) => service.start({ parsed: { chapters: [{ content: '正文' }], metadata: {} } });
  try {
    let collected = 0;
    const service = create({ startAnalyses: async () => ({}), finalizeAnalyses: async () => { collected++; return { status: 'complete' }; } });
    const run = await start(service);
    await service.resume(run.runId);
    await delay(180); // Actual work is already done; caller polling is deliberately late.
    assert.equal(collected, 1, 'collect results without waiting for another caller');
    assert.equal((await service.get(run.runId)).state, 'analyzing');
    assert.equal((await service.resume(run.runId)).state, 'review');
    assert.equal(collected, 1);

    const command = store.command.bind(store);
    const delayedAck = create({ startAnalyses: async () => ({}), finalizeAnalyses: async () => ({ status: 'complete' }) });
    const ackRun = await start(delayedAck);
    store.command = async (id, name, ...args) => { if (id === ackRun.runId && name === 'analysisStarted') await delay(180); return command(id, name, ...args); };
    assert.equal((await delayedAck.resume(ackRun.runId)).state, 'analyzing', 'slow durable acknowledgement is not active analyzer time');
    assert.equal((await delayedAck.resume(ackRun.runId)).state, 'review');
    store.command = command;

    const hungWithSlowAck = create({ startAnalyses: async () => ({}), finalizeAnalyses: () => new Promise(() => {}) });
    const slowAckRun = await start(hungWithSlowAck);
    store.command = async (id, name, ...args) => { if (id === slowAckRun.runId && name === 'analysisStarted') await delay(180); return command(id, name, ...args); };
    const slowAckResult = await hungWithSlowAck.resume(slowAckRun.runId);
    assert.equal(slowAckResult.state, 'interrupted');
    assert.equal(slowAckResult.error.code, 'import_timeout', 'slow start acknowledgement cannot overwrite a real analyzer timeout');
    store.command = command;

    const blocked = create({ startAnalyses: async () => ({}), finalizeAnalyses: async () => {
      const until = performance.now() + 140; while (performance.now() < until) { /* synchronous parser/merge work blocks timer delivery */ }
      return { status: 'complete' };
    } });
    const blockedRun = await start(blocked); await blocked.resume(blockedRun.runId);
    const blockedResult = await blocked.resume(blockedRun.runId);
    assert.equal(blockedResult.state, 'interrupted', 'elapsed analyzer work must honor the deadline even when the event loop blocks timer delivery');
    assert.equal(blockedResult.error.code, 'import_timeout');

    let release;
    const slow = create({ startAnalyses: async () => ({}), finalizeAnalyses: () => new Promise((resolve) => { release = resolve; }) });
    const slowRun = await start(slow); await slow.resume(slowRun.runId);
    const joining = slow.resume(slowRun.runId); await delay(180);
    const timedOut = await joining;
    assert.equal(timedOut.state, 'interrupted'); assert.equal(timedOut.error.code, 'import_timeout');
    release({ status: 'complete' }); await delay(40);
    assert.equal((await slow.get(slowRun.runId)).error.code, 'import_timeout', 'late success cannot replace the timeout with invalid-state failure or review');

    const hungStart = create({ startAnalyses: () => new Promise(() => {}), finalizeAnalyses: async () => { throw new Error('must not finalize'); } });
    const hung = await start(hungStart);
    const result = await hungStart.resume(hung.runId);
    assert.equal(result.state, 'interrupted'); assert.equal(result.error.code, 'import_timeout');

    let settle;
    const cancel = create({ startAnalyses: async () => ({}), finalizeAnalyses: () => new Promise((resolve) => { settle = resolve; }) });
    const cancelled = await start(cancel); await cancel.resume(cancelled.runId);
    await cancel.cancel(cancelled.runId); settle({ status: 'complete' }); await delay(130);
    assert.equal((await cancel.get(cancelled.runId)).state, 'cancelled');
    console.log('TEST_PASS unchanged 100ms deadline: eager result collection, slow caller, actual timeout, hung start, late success and cancel');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
