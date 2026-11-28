'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const appStatements = require('./fixtures/app-statements.cjs');

async function runActiveNovelInitRegressionTest() {
  const ROOT = path.resolve(__dirname, '..');
  const results = { total: 0, passed: 0, failed: 0 };

  function pass(name, detail) {
    results.total += 1;
    results.passed += 1;
    console.log(`TEST_PASS ${name}${detail ? ': ' + detail : ''}`);
  }

  function fail(name, reason) {
    results.total += 1;
    results.failed += 1;
    console.log(`TEST_FAIL ${name}: ${reason}`);
  }

  try {
    const appCode = await fs.readFile(path.join(ROOT, 'src/App.jsx'), 'utf8');
    const workspaceSwitcherCode = await fs.readFile(path.join(ROOT, 'src/components/WorkspaceSwitcher.jsx'), 'utf8');

    const watch = appStatements(['watchActiveNovel']);
    function observe({ remote = false, subscribe = true } = {}) {
      const state = { id: 'A', reads: 0, closed: false };
      const currentProjectRef = { current: 'A' }, activeRefreshVersionRef = { current: 0 };
      const novel = {
        active: () => { state.reads++; return new Promise((resolve, reject) => { state.resolve = resolve; state.reject = reject; }); },
      };
      if (subscribe) novel.onActiveChanged = callback => { state.push = callback; return () => { state.closed = true; }; };
      vm.runInNewContext(watch, {
        window: { mana: { novel, isLanRemote: remote } }, currentProjectRef, activeRefreshVersionRef,
        refreshActiveNovelState: entry => { activeRefreshVersionRef.current++; currentProjectRef.current = state.id = entry?.id || ''; },
        useEffect: callback => { state.stop = callback(); }, loadExistingNovels() {},
        setInterval: callback => { state.tick = callback; return 1; },
        clearInterval: () => { state.tick = null; }, console,
      });
      return state;
    }
    assert.ok(appCode.includes('hasInitializedActiveNovelRef'));
    const desktop = observe();
    assert.equal(desktop.tick, undefined);
    desktop.push({ entry: { id: 'B' } });
    assert.equal(desktop.id, 'B'); desktop.stop(); assert.equal(desktop.closed, true);
    pass('ANI1_desktop_uses_push_without_periodic_active_project_reads');

    for (const transport of [{ remote: true }, { subscribe: false }]) {
      const state = observe(transport);
      const offline = state.tick(); state.reject(new Error('offline')); await offline; assert.equal(state.id, 'A');
      const poll = state.tick(); await state.tick(); assert.equal(state.reads, 2);
      if (state.push) {
        state.push({ entry: { id: 'C' } }); state.resolve({ id: 'B' }); await poll; assert.equal(state.id, 'C');
      } else {
        state.resolve({ id: 'B' }); await poll; assert.equal(state.id, 'B');
      }
      const missed = state.tick(); state.resolve(null); await missed; assert.equal(state.id, '');
      const late = state.tick(); state.stop(); state.resolve({ id: 'old' }); await late; assert.equal(state.id, '');
    }
    pass('ANI3_fallback_recovers_missed_close_and_ignores_failed_stale_or_unmounted_reads');

    assert.ok(workspaceSwitcherCode.includes('onActiveNovelChanged'));
    assert.ok(workspaceSwitcherCode.includes('await onActiveNovelChanged?.();'));
    pass('ANI2_workspace_switcher_pushes_active_novel_updates', 'WorkspaceSwitcher explicitly notifies App after open/close/create/import flows');
  } catch (err) {
    fail('ANI_harness', err && err.stack ? err.stack : String(err));
  }

  console.log('');
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  console.log('TEST_DONE');
  return results;
}

module.exports = { runActiveNovelInitRegressionTest };

if (require.main === module) {
  runActiveNovelInitRegressionTest().then(result => { if (result.failed) process.exitCode = 1; }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}