'use strict';

const assert = require('node:assert/strict');

async function runAppSettingsUiCases(win) {
  const store = require('../src/main/store/appConfig');
  const originalLoadPublic = store.loadPublic;
  const originalSave = store.save;
  const js = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const wait = async (fn, label) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      if (await fn()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(label);
  };
  const gate = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
  };
  const clickButton = label => js(label => {
    const button = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label);
    if (!button) throw new Error(`missing button ${label}`);
    button.click();
  }, label);
  const clickSave = kind => js(kind => {
    const label = kind === 'search' ? '保存搜索设置' : '保存设置';
    const button = [...document.querySelectorAll('button')].find(el => [label, '已保存'].includes(el.textContent.trim()));
    if (!button) throw new Error(`missing save button ${label}`);
    button.click();
  }, kind);
  const form = kind => js(kind => {
    const label = kind === 'search' ? '保存搜索设置' : '保存设置';
    const save = [...document.querySelectorAll('button')].find(el => [label, '已保存'].includes(el.textContent.trim()));
    if (!save) return null;
    const cleanupLabels = ['立即清理超出上限的对话', '立即清理超出上限的日志'];
    const cleanup = cleanupLabels.map(text => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === text)).filter(Boolean);
    if (kind === 'search') {
      const fields = [...document.querySelectorAll('input[name="searchEngine"], input[type="range"]')];
      return {
        disabled: save.disabled && fields.every(el => el.disabled),
        saveDisabled: save.disabled,
        saved: save.textContent.trim() === '已保存',
        error: document.querySelector('[role="alert"]')?.textContent.trim() || '',
        values: {
          engine: document.querySelector('input[name="searchEngine"]:checked')?.value,
          concurrency: Number(document.querySelector('input[type="range"]')?.value),
        },
      };
    }
    const fields = [...document.querySelectorAll('input[type="number"]')];
    return {
      disabled: save.disabled && fields.every(el => el.disabled) && cleanup.length === 2 && cleanup.every(el => el.disabled),
      saveDisabled: save.disabled,
      cleanupDisabled: cleanup.length === 2 && cleanup.every(el => el.disabled),
      saved: save.textContent.trim() === '已保存',
      error: document.querySelector('[role="alert"]')?.textContent.trim() || '',
      values: { chatMaxMB: Number(fields[0]?.value), offlineMaxMB: Number(fields[1]?.value) },
    };
  }, kind);
  const edit = (kind, values) => js((kind, values) => {
    const setValue = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    if (kind === 'search') {
      document.querySelector(`input[name="searchEngine"][value="${values.engine}"]`).click();
      setValue(document.querySelector('input[type="range"]'), values.concurrency);
    } else {
      const fields = document.querySelectorAll('input[type="number"]');
      setValue(fields[0], values.chatMaxMB);
      setValue(fields[1], values.offlineMaxMB);
    }
  }, kind, values);
  const waitValues = async (kind, values) => {
    await wait(async () => JSON.stringify((await form(kind))?.values) === JSON.stringify(values), `${kind} values`);
  };
  const assertDisk = async (kind, values) => {
    const cfg = await store.load();
    if (kind === 'search') {
      assert.equal(cfg.searchEngine, values.engine);
      assert.equal(cfg.enrichmentConcurrency, values.concurrency);
    } else {
      assert.equal(cfg.storageQuota.chatHistoryMaxMB, values.chatMaxMB);
      assert.equal(cfg.storageQuota.offlineLogMaxMB, values.offlineMaxMB);
    }
  };

  const initial = {
    search: { engine: 'wikipedia', concurrency: 21 },
    storage: { chatMaxMB: 384, offlineMaxMB: 128 },
  };
  const edited = {
    search: { engine: 'moegirl', concurrency: 17 },
    storage: { chatMaxMB: 333, offlineMaxMB: 99 },
  };
  const unsaved = {
    search: { engine: 'duckduckgo', concurrency: 19 },
    storage: { chatMaxMB: 322, offlineMaxMB: 88 },
  };
  await originalSave({
    searchEngine: initial.search.engine,
    enrichmentConcurrency: initial.search.concurrency,
    storageQuota: { chatHistoryMaxMB: initial.storage.chatMaxMB, offlineLogMaxMB: initial.storage.offlineMaxMB },
  });
  await wait(() => js(() => !!document.querySelector('[title="设置"], [title="Settings"]')), 'settings menu missing');
  await js(() => document.querySelector('[title="设置"], [title="Settings"]').click());

  let checks = 0;
  for (const kind of ['search', 'storage']) {
    const readStarted = gate();
    const releaseRead = gate();
    const releaseFailure = gate();
    const failure = `${kind} 首次设置写入失败`;
    const nextFailure = `${kind} 后续设置写入失败`;
    let writes = 0;
    store.loadPublic = async () => {
      const cfg = await originalLoadPublic();
      readStarted.resolve();
      await releaseRead.promise;
      return cfg;
    };
    store.save = async () => { writes++; };
    try {
      const category = kind === 'search' ? '搜索引擎' : '存储空间';
      await wait(() => js(category => [...document.querySelectorAll('button')].some(el => el.textContent.trim().startsWith(category)), category), `${category} menu missing`);
      await js(category => [...document.querySelectorAll('button')].find(el => el.textContent.trim().startsWith(category)).click(), category);
      await readStarted.promise;
      assert.equal((await form(kind)).disabled, true, `${kind} controls must wait for host config`);
      await clickSave(kind);
      assert.equal(writes, 0, `${kind} must not save temporary defaults`);
      await assertDisk(kind, initial[kind]);

      releaseRead.resolve();
      await wait(async () => !(await form(kind)).saveDisabled, `${kind} did not finish loading`);
      await waitValues(kind, initial[kind]);
      if (kind === 'storage') assert.equal((await form(kind)).cleanupDisabled, false);

      await edit(kind, edited[kind]);
      await waitValues(kind, edited[kind]);
      store.save = async () => { writes++; await releaseFailure.promise; throw new Error(failure); };
      await clickSave(kind);
      await wait(() => writes === 1, `${kind} failed save not called`);
      assert.equal((await form(kind)).disabled, true, `${kind} controls must wait for pending save`);
      releaseFailure.resolve();
      await wait(async () => (await form(kind)).error.includes(failure), `${kind} save error missing`);
      await waitValues(kind, edited[kind]);
      assert.equal((await form(kind)).saved, false);
      assert.equal((await form(kind)).saveDisabled, false);
      if (kind === 'storage') assert.equal((await form(kind)).cleanupDisabled, false);
      await assertDisk(kind, initial[kind]);

      store.save = async (...args) => { writes++; return originalSave(...args); };
      await clickSave(kind);
      await wait(async () => (await form(kind)).saved, `${kind} retry receipt missing`);
      assert.equal((await form(kind)).error, '');
      await assertDisk(kind, edited[kind]);

      await edit(kind, unsaved[kind]);
      await waitValues(kind, unsaved[kind]);
      assert.equal((await form(kind)).saved, false, `${kind} stale receipt survived editing`);
      store.save = async () => { writes++; throw new Error(nextFailure); };
      await clickSave(kind);
      await wait(async () => (await form(kind)).error.includes(nextFailure), `${kind} next failure was masked`);
      assert.equal((await form(kind)).saved, false);
      await assertDisk(kind, edited[kind]);
      checks++;
      console.log(`TEST_PASS app_settings_ui_${kind}_slow_load_failure_retry_and_cleanup_gates`);
    } finally {
      releaseRead.resolve();
      releaseFailure.resolve();
      store.loadPublic = originalLoadPublic;
      store.save = originalSave;
    }
  }
  return checks;
}

module.exports = { runAppSettingsUiCases };
