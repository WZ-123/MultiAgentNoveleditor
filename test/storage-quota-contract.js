'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function snapshot(dir) {
  const files = (await fs.readdir(dir)).sort();
  return Object.fromEntries(await Promise.all(files.map(async name => [name, await fs.readFile(path.join(dir, name), 'utf8')])));
}

async function assertNoDeletion(store, dir, limits) {
  for (const limit of limits) {
    const before = await snapshot(dir);
    assert.deepEqual(await store.enforceQuota(limit), { deleted: 0 });
    assert.deepEqual(await snapshot(dir), before);
  }
}

function singleDeletionLimit(totalBytes, oldestBytes) {
  const limit = Math.floor((totalBytes - oldestBytes) / 0.9) + 1;
  assert.ok(totalBytes > limit, 'quota fixture must exceed its limit');
  assert.ok(Math.floor(limit * 0.9) < totalBytes, 'quota fixture must require deletion');
  assert.ok(Math.floor(limit * 0.9) >= totalBytes - oldestBytes, 'quota fixture must require only one deletion');
  return limit;
}

module.exports = async function runStorageQuotaContract() {
  const { quotaBytesFromMB, quotaMBForSave } = require('../src/domain/storageQuota.mjs');
  for (const invalid of [true, false, [1], {}, null, undefined, NaN, Infinity, '', '  ', 'bad']) {
    assert.equal(quotaBytesFromMB(invalid), 0);
    assert.throws(() => quotaMBForSave(invalid), TypeError);
  }
  for (const disabled of [0, -1, Number.MAX_VALUE]) assert.equal(quotaBytesFromMB(disabled), 0);
  assert.equal(quotaBytesFromMB('1.5'), 1572864);
  assert.equal(quotaBytesFromMB(1), 1048576);
  assert.equal(quotaMBForSave('12.9'), 12);
  assert.equal(quotaMBForSave(1), 10);

  const history = require('../src/main/store/chatHistory');
  const offline = require('../src/main/store/offlineLog');
  const { syncEntry } = require('../src/main/sync/offlineSync');
  const root = process.env.MANA_USER_DATA_ROOT;
  const chatDir = path.join(root, 'chat-threads');
  const logDir = path.join(root, 'offline-logs');
  const threads = [];
  for (const [index, marker] of ['甲', '乙', '丙'].entries()) {
    const thread = await history.createThread({ title: `配额边界${marker}` });
    await history.appendMessage(thread.id, history.createMessage({ role: 'user', text: `${marker}${'原始正文'.repeat(256)}` }));
    threads.push(thread);
    if (index < 2) await new Promise(resolve => setTimeout(resolve, 10));
  }
  const entries = [];
  for (let index = 0; index < 3; index++) {
    const novelId = `book${index}`;
    const entry = await offline.appendEntry({ type: 'style', novelId, persistence: 'local_committed', payload: { text: '临时内容'.repeat(900) } });
    await syncEntry(novelId, entry.id);
    entries.push(entry);
    if (index < 2) await new Promise(resolve => setTimeout(resolve, 10));
  }
  const pending = await offline.appendEntry({ type: 'style', novelId: 'pendingBook', persistence: 'pending', payload: { text: '未同步内容' } });
  const pendingFile = path.join(logDir, `${pending.novelId}-${pending.timestamp.slice(0, 10)}.jsonl`);

  for (const [store, dir] of [[history, chatDir], [offline, logDir]]) {
    const { totalBytes } = await store.getStorageStats();
    const justBelow = Math.ceil(totalBytes / 0.95);
    assert.ok(totalBytes < justBelow && totalBytes > Math.floor(justBelow * 0.9));
    await assertNoDeletion(store, dir, [justBelow, totalBytes, String(totalBytes), true, [1], 'not-a-number', NaN, Infinity, -Infinity, 0, -1, '', null, undefined]);
  }

  const chatStats = await history.getStorageStats();
  const oldestChatBytes = (await fs.stat(path.join(chatDir, `${threads[0].id}.json`))).size;
  assert.equal((await history.enforceQuota(String(singleDeletionLimit(chatStats.totalBytes, oldestChatBytes)))).deleted, 1);
  assert.equal(await history.getThread(threads[0].id), null);
  for (const thread of threads.slice(1)) assert.ok(await history.getThread(thread.id));

  const logStats = await offline.getStorageStats();
  const oldestLog = path.join(logDir, `${entries[0].novelId}-${entries[0].timestamp.slice(0, 10)}.jsonl`);
  const oldestLogBytes = (await fs.stat(oldestLog)).size;
  assert.equal((await offline.enforceQuota(String(singleDeletionLimit(logStats.totalBytes, oldestLogBytes)))).deleted, 1);
  await assert.rejects(fs.stat(oldestLog), error => error.code === 'ENOENT');
  for (const entry of entries.slice(1)) {
    await fs.stat(path.join(logDir, `${entry.novelId}-${entry.timestamp.slice(0, 10)}.jsonl`));
  }
  await fs.stat(pendingFile);

  for (const thread of await history.listThreads()) await history.deleteThread(thread.id);
};
