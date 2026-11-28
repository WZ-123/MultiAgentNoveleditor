'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const statements = require('./fixtures/app-statements.cjs');

const handlers = statements(
  ['reset', 'beginImportView', 'restoreImport', 'handleStartAnalysis', 'handleSkipAnalysis'],
  path.join(__dirname, '../src/components/ImportNovelPanel.jsx'), 'ImportNovelPanel',
);

function panel() {
  const resume = Promise.withResolvers(), cancel = Promise.withResolvers(), observing = Promise.withResolvers();
  const state = {};
  const context = {
    requests: { current: {} }, importRun: { runId: 'A' },
    analysisTaskDefinitions: [{ id: 'world', label: '世界观' }], useCallback: fn => fn,
    mana: { import: {
      resume: async (id, report) => {
        assert.equal(id, 'A');
        if (!report) return { runId: id, state: 'analyzing' };
        observing.resolve(report);
        return resume.promise;
      },
      cancel: () => cancel.promise,
      get: async id => ({ runId: id, state: 'cancelled' }), getStaging() {},
    } },
    showCompleted: async snapshot => { state.ImportRun = snapshot; state.Step = 'done'; },
  };
  for (const [, field] of handlers.matchAll(/\bset([A-Z]\w*)\(/g)) {
    context['set' + field] = value => { state[field] = typeof value === 'function' ? value(state[field]) : value; };
  }
  const actions = vm.runInNewContext(
    handlers + '\n;({ reset, restoreImport, handleStartAnalysis, handleSkipAnalysis })', context,
  );
  return { actions, state, resume, cancel, observing };
}

for (const finalState of ['cancelled', 'completed']) {
  test('acknowledged ' + finalState + ' wins over a delayed analysis response', async () => {
    const { actions, state, resume, cancel, observing } = panel();
    const analyzing = actions.handleStartAnalysis('A');
    const report = await observing.promise;
    const cancelling = actions.handleSkipAnalysis();
    report({ taskId: 'world', status: 'running' });
    assert.equal(state.AnalysisTasks[0].status, 'running');
    cancel.resolve({ runId: 'A', state: finalState });
    await cancelling;
    report({ taskId: 'world', status: 'error' });
    resume.resolve({ runId: 'A', state: 'review', checkpoints: [{ phase: 'review', analysis: { reviewId: 'old' } }] });
    await analyzing;
    assert.equal(state.ImportRun.state, finalState);
    assert.equal(state.Step, finalState === 'completed' ? 'done' : 'cancelled');
    assert.equal(state.AnalysisTasks[0].status, 'running');
    assert.ok(!state.FactReviewId);
  });
}

for (const outcome of ['reply', 'error']) {
  test('a closed and reopened panel ignores the previous cancellation ' + outcome, async () => {
    const { actions, state, cancel } = panel();
    const cancelling = actions.handleSkipAnalysis();
    actions.reset();
    await actions.restoreImport('B');
    if (outcome === 'reply') cancel.resolve({ runId: 'A', state: 'completed' });
    else cancel.reject(new Error('previous request failed'));
    await cancelling;
    assert.equal(state.ImportRun.runId, 'B');
    assert.equal(state.Step, 'cancelled');
    assert.equal(state.Error, '');
  });
}

test('selecting another recoverable run supersedes a pending cancellation immediately', async () => {
  const { actions, state, cancel } = panel();
  const cancelling = actions.handleSkipAnalysis();
  await actions.restoreImport('B');
  cancel.resolve({ runId: 'A', state: 'completed' });
  await cancelling;
  assert.equal(state.ImportRun.runId, 'B');
  assert.equal(state.Step, 'cancelled');
});
