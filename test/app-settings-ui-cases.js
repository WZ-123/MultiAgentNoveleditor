'use strict';

const assert = require('node:assert/strict');

async function runAppSettingsUiCases(win, shot) {
  const fs = require('node:fs/promises');
  const path = require('node:path');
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
  const openCategory = category => js(category => {
    [...document.querySelectorAll('button')].find(el => el.textContent.trim().startsWith(category)).click();
  }, category);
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
      await openCategory(category);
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
  const root = process.env.MANA_USER_DATA_ROOT;
  assert.ok(root, 'quota cleanup needs isolated user data');
  const history = require('../src/main/store/chatHistory');
  const offline = require('../src/main/store/offlineLog');
  const text = 'x'.repeat(10.25 * 1024 * 1024);
  const thread = await history.createThread({ title: '存储上限测试' });
  await history.appendMessage(thread.id, history.createMessage({ role: 'user', text }));
  const entry = await offline.appendEntry({ novelId: 'quotaTest', type: 'style', persistence: 'local_committed', payload: { text } });
  await require('../src/main/sync/offlineSync').syncEntry(entry.novelId, entry.id);
  const chatDir = path.join(root, 'chat-threads');
  const logDir = path.join(root, 'offline-logs');
  const chatFile = path.join(chatDir, thread.id + '.json');
  const logFile = path.join(logDir, entry.novelId + '-' + entry.timestamp.slice(0, 10) + '.jsonl');
  const chatBefore = await fs.readFile(chatFile);
  const logBefore = await fs.readFile(logFile);
  const reloadStorage = async storageQuota => {
    await openCategory('搜索引擎');
    await wait(async () => (await form('search'))?.saveDisabled === false, 'search not ready');
    await originalSave({ storageQuota });
    await openCategory('存储空间');
    await wait(async () => (await form('storage'))?.saveDisabled === false, 'storage not ready');
  };
  const clean = async (label, unit, dir, suffix) => {
    const count = async () => (await fs.readdir(dir)).filter(name => name.endsWith(suffix) && name !== 'index.json').length;
    const before = await count();
    await clickButton(label);
    await wait(() => js(() => window.quotaReceipts.length > 0), label + ' missing receipt');
    const deleted = before - await count();
    assert.equal(await js(() => window.quotaReceipts.shift()), `已清理 ${deleted} 个${unit}`);
    return deleted;
  };
  await js(() => {
    window.quotaReceipts = [];
    window.originalQuotaAlert = window.alert;
    window.alert = message => window.quotaReceipts.push(message);
  });
  try {
    for (const invalid of [true, false]) {
      await reloadStorage(invalid
        ? { chatHistoryMaxMB: true, offlineLogMaxMB: [1] }
        : { chatHistoryMaxMB: '10', offlineLogMaxMB: '10' });
      if (invalid) {
        const inputs = await js(() => [...document.querySelectorAll('input[type="number"]')]
          .map(input => [input.value, input.defaultValue]));
        assert.deepEqual(inputs, [['', ''], ['', '']], 'invalid quotas must render as empty inputs');
        await clickSave('storage');
        await wait(async () => (await form('storage')).error.includes('存储上限必须是数字'), 'invalid quota saved');
        assert.deepEqual((await store.load()).storageQuota, { chatHistoryMaxMB: true, offlineLogMaxMB: [1] });
      } else {
        await waitValues('storage', { chatMaxMB: 10, offlineMaxMB: 10 });
        const stats = await Promise.all([history.getStorageStats(), offline.getStorageStats()]);
        const sizes = stats.map(item => (item.totalBytes / 1024 / 1024).toFixed(2) + ' MB');
        await wait(() => js(sizes => [...document.querySelectorAll('span')].some(el => el.textContent.startsWith(sizes[0] + ' ('))
          && [...document.querySelectorAll('span')].some(el => el.textContent === sizes[1]), sizes), 'over-limit sizes missing');
        await shot('storage-quota-overflow');
      }
      const chats = await clean('立即清理超出上限的对话', '旧对话', chatDir, '.json');
      const logs = await clean('立即清理超出上限的日志', '旧日志文件', logDir, '.jsonl');
      if (invalid) {
        assert.deepEqual([chats, logs], [0, 0]);
        assert.ok(chatBefore.equals(await fs.readFile(chatFile)));
        assert.ok(logBefore.equals(await fs.readFile(logFile)));
      } else {
        assert.ok(chats > 0 && logs > 0);
        for (const file of [chatFile, logFile]) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
        assert.equal(await history.getThread(thread.id), null);
      }
      checks++;
      console.log('TEST_PASS app_settings_ui_quota_' + (invalid ? 'invalid_preserved' : 'numeric_string_cleaned'), { chats, logs });
    }
  } finally {
    await js(() => {
      window.alert = window.originalQuotaAlert;
      delete window.originalQuotaAlert;
      delete window.quotaReceipts;
    });
  }
  const lan = require('../src/main/lan/remoteServer');
  const originalStatus = lan.getStatus;
  const originalApply = lan.applyConfig;
  const originalLoad = store.load;
  const initialLan = (await originalLoad()).lanRemote;
  const attempts = [];
  const releaseRead = gate();
  let live = { running: false };
  const portValue = () => js(() => document.querySelector('input[type="number"]')?.value);
  const editPort = value => js(value => {
    const input = document.querySelector('input[type="number"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  const waitStatus = label => wait(() => js(label =>
    [...document.querySelectorAll('span')].some(el => el.textContent.trim() === label), label), 'missing LAN state ' + label);
  lan.getStatus = () => live;
  lan.applyConfig = async config => {
    attempts.push(config);
    if (config.enabled && attempts.length <= 3) throw new Error('QA_PORT_BUSY');
    live = { running: config.enabled, port: config.port };
    return live;
  };
  try {
    await originalSave({ lanRemote: { enabled: true, port: 9123 } });
    await openCategory('局域网遥控');
    await waitStatus('未能启动');
    assert.equal(await portValue(), '9123');
    await editPort('9234');
    await originalSave({ lanRemote: { enabled: false, port: 9345 } });
    // Wait for the actual five-second polling callback, independently of the refresh button.
    await waitStatus('已关闭');
    assert.equal(await portValue(), '9234');
    assert.equal(attempts.length, 0);
    await editPort('');
    live = { running: true, port: 9456 };
    await clickButton('刷新状态');
    await waitStatus('运行中');
    assert.equal(await portValue(), '9456');
    live = { running: false };
    await clickButton('刷新状态');
    await waitStatus('已关闭');
    assert.equal(await portValue(), '');
    await clickButton('开启遥控');
    assert.equal(attempts.length, 0);
    checks++;
    console.log('TEST_PASS app_settings_ui_lan_poll_and_refresh_preserve_draft');

    await editPort('9234');
    lan.getStatus = () => { throw new Error('QA_STATUS_FAILED'); };
    await clickButton('刷新状态');
    await wait(() => js(() => document.body.innerText.includes('QA_STATUS_FAILED')), 'LAN read error missing');
    assert.equal(await portValue(), '9234');
    lan.getStatus = () => live;
    await clickButton('开启遥控');
    await wait(() => js(() => document.body.innerText.includes('QA_PORT_BUSY')), 'LAN start error missing');
    await waitStatus('未能启动');
    await editPort('9456');
    await clickButton('关闭遥控');
    await waitStatus('已关闭');
    assert.equal(await portValue(), '9456');
    assert.deepEqual(attempts, [{ enabled: true, port: 9234 }, { enabled: false, port: 9234 }]);
    assert.deepEqual((await originalLoad()).lanRemote, attempts[1]);
    checks++;
    console.log('TEST_PASS app_settings_ui_lan_cancel_failed_start_without_submitting_draft');

    await editPort('9234');
    await clickButton('开启遥控');
    await waitStatus('未能启动');
    assert.equal(await portValue(), '9234');
    assert.deepEqual((await originalLoad()).lanRemote, { enabled: true, port: 9234 });
    await shot('lan-retry');

    // Delay an old status read across a successful retry, then return the pre-retry state.
    let waiting = false;
    let staleDelivered = false;
    store.load = async () => {
      const cfg = await originalLoad();
      store.load = originalLoad;
      waiting = true;
      await releaseRead.promise;
      lan.getStatus = () => {
        staleDelivered = true;
        lan.getStatus = () => live;
        return { running: false };
      };
      return cfg;
    };
    await clickButton('刷新状态');
    await wait(() => waiting, 'old LAN status request not started');
    await clickButton('开启遥控');
    await waitStatus('运行中');
    assert.deepEqual(attempts.slice(2), [{ enabled: true, port: 9234 }, { enabled: true, port: 9234 }]);
    releaseRead.resolve();
    await wait(() => staleDelivered, 'old LAN status not delivered');
    await clickButton('关闭遥控');
    await waitStatus('已关闭');
    assert.deepEqual(attempts[4], { enabled: false, port: 9234 });
    assert.deepEqual((await originalLoad()).lanRemote, attempts[4]);
    checks++;
    console.log('TEST_PASS app_settings_ui_lan_retry_ignores_late_status');
  } finally {
    releaseRead.resolve();
    store.load = originalLoad;
    lan.getStatus = originalStatus;
    lan.applyConfig = originalApply;
    await originalSave({ lanRemote: initialLan });
  }
  return checks;
}

module.exports = { runAppSettingsUiCases };
