'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const novels = require('../src/main/store/novels');
const data = require('../src/main/store/novelData');
const { readResource } = require('../src/main/mcp/novelResources');
const { applyPrepared, prepareChanges, recoverIncompleteTransactions: recover } = require('../src/main/mcp/mutationService');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-recovery-'));
  const previous = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user');
  t.after(async () => {
    if (previous === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previous;
    await fs.rm(root, { recursive: true, force: true });
  });
  const entry = await novels.createNovel({ title: '原小说', dir: path.join(root, 'novel') });
  await data.writeWorld(entry.dir, { lore: '旧甲', places: [{ name: '原地点' }] });
  const file = path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json');
  const read = async () => JSON.parse(await fs.readFile(file, 'utf8'));
  const world = () => data.readWorld(entry.dir);
  async function prepare(pair = false) {
    const changes = [];
    for (const [resourceRef, content] of [['world:lore', '共同模板'], ['world:places', '[]']].slice(0, pair ? 2 : 1)) {
      const { sourceHash } = await readResource(entry, resourceRef);
      changes.push({ resourceRef, content, baseHash: sourceHash, mode: 'replace' });
    }
    return prepareChanges(entry, { reason: '恢复回归', changes });
  }
  async function reopen(pair, edit, legacy = true) {
    return interrupt(await prepare(pair), edit, legacy);
  }
  async function interrupt(staged, edit, legacy) {
    await applyPrepared(entry, staged);
    const wal = await read();
    const record = wal.transactions.at(-1);
    record.status = 'prepared';
    delete record.committedAt;
    if (legacy) {
      delete record.verifiedResources;
      for (const item of record.resources) delete item.afterExists;
    }
    edit?.(record);
    await fs.writeFile(file, JSON.stringify(wal));
  }
  return { root, entry, file, read, world, prepare, reopen, interrupt };
}

test('a different novel occupying the same path is never restored from the old journal', async t => {
  const { root, entry, read, world, reopen } = await fixture(t);
  await reopen();
  const other = await novels.createNovel({ title: '新小说', dir: path.join(root, 'other') });
  assert.notEqual(other.id, entry.id);
  await data.writeWorld(other.dir, { lore: '共同模板' });
  await fs.rename(entry.dir, path.join(root, 'moved'));
  await fs.rename(other.dir, entry.dir);
  await assert.rejects(recover(), { code: 'recovery_required' });
  assert.equal((await world()).lore, '共同模板');
  assert.equal((await read()).transactions.at(-1).status, 'recovery_required');
});

for (const damaged of [true, false]) {
  test((damaged ? 'a damaged before image' : 'an external edit') + ' blocks the entire rollback', async t => {
    const { entry, read, world, reopen } = await fixture(t);
    await reopen(true, record => { if (damaged) record.resources[0].before = '错误内容'; });
    if (!damaged) await data.writeWorld(entry.dir, { lore: '作者的新稿' });
    const before = await world();
    await assert.rejects(recover(), { code: 'recovery_required' });
    assert.deepEqual(await world(), before);
    assert.equal((await read()).blocked, true);
    await assert.rejects(recover(), { code: 'recovery_required' });
  });
}

test('a queued author save survives recovery after the current snapshot was read', async t => {
  const { entry, read, world, reopen } = await fixture(t);
  await reopen();
  const captured = Promise.withResolvers(), resume = Promise.withResolvers();
  const original = data.readWorld;
  let pause = true;
  data.readWorld = async (...args) => {
    const result = await original(...args);
    if (pause) {
      pause = false;
      captured.resolve();
      await resume.promise;
    }
    return result;
  };
  try {
    const recovering = recover();
    await Promise.race([captured.promise, recovering]);
    const author = data.writeWorld(entry.dir, { lore: '作者的新稿' });
    resume.resolve();
    await Promise.all([author, recovering]);
    assert.equal((await world()).lore, '作者的新稿');
    assert.equal((await read()).transactions.at(-1).status, 'rolled_back');
    await recover();
    assert.equal((await world()).lore, '作者的新稿');
  } finally { resume.resolve(); data.readWorld = original; }
});

test('failure after restoring the first resource rolls back that write too', async t => {
  const { world, reopen, read } = await fixture(t);
  await reopen(true);
  const before = await world();
  const original = data.writeWorld;
  let writes = 0;
  data.writeWorld = async (...args) => {
    if (++writes === 2) throw new Error('模拟第二次写入失败');
    return original(...args);
  };
  try { await assert.rejects(recover(), { code: 'recovery_required' }); }
  finally { data.writeWorld = original; }
  assert.equal(writes, 2);
  assert.deepEqual(await world(), before);
  assert.equal((await read()).transactions.at(-1).status, 'recovery_required');
});

test('two processes commit without losing receipts or rolling back a live writer', async t => {
  const { root, entry, prepare, world, read } = await fixture(t);
  const other = await novels.createNovel({ title: '另一部小说', dir: path.join(root, 'other') });
  const otherPatch = await prepareChanges(other, { reason: '另一进程提交', changes: [
    { resourceRef: 'world:lore', mode: 'replace', content: '乙稿', baseHash: (await readResource(other, 'world:lore')).sourceHash },
  ] });
  const staged = await prepare();
  const recorded = Promise.withResolvers(), resume = Promise.withResolvers();
  const original = data.writeWorld;
  data.writeWorld = async (...args) => {
    const result = await original(...args);
    recorded.resolve();
    await resume.promise;
    return result;
  };
  const applying = applyPrepared(entry, staged);
  try {
    await Promise.race([recorded.promise, applying]);
    assert.equal((await read()).transactions.at(-1).status, 'prepared');
    // Signal only after the second process tries the WAL lock or actually
    // reads the prepared bytes (old behavior). No sleep-based race.
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs/promises');
      const locks = require('proper-lockfile');
      const lock = locks.lock, read = fs.readFile;
      const path = require('node:path');
      locks.lock = (file, ...args) => {
        if (file.includes('mutation-service')) process.stdout.write('locking');
        return lock(file, ...args);
      };
      fs.readFile = async (file, ...args) => {
        const bytes = await read(file, ...args);
        if (path.basename(file) === 'wal.json') process.stdout.write('loaded');
        return bytes;
      };
      require('./src/main/mcp/mutationService').applyPrepared(...JSON.parse(process.argv[1]))
        .catch(e => { console.error(e); process.exitCode = 1; });
    `, JSON.stringify([other, otherPatch])], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'] });
    const done = once(child, 'exit');
    await Promise.race([once(child.stdout, 'data'), done]);
    resume.resolve();
    await applying;
    assert.equal((await done)[0], 0);
  } finally { resume.resolve(); data.writeWorld = original; await applying; }
  assert.equal((await world()).lore, '共同模板');
  assert.equal((await data.readWorld(other.dir)).lore, '乙稿');
  assert.deepEqual((await read()).transactions.map(tx => [tx.novelId, tx.status]), [[entry.id, 'committed'], [other.id, 'committed']]);
});

for (const [field, value, legacy] of [
  ['before', undefined, false], ['existed', 'false', true], ['existed', false, false], ['beforeHash', 'invalid', true],
]) {
  test(`${legacy ? 'legacy' : 'current'} journal rejects inconsistent ${field} (${typeof value})`, async t => {
    const { reopen, world, read } = await fixture(t);
    await reopen(false, record => { record.resources[0][field] = value; }, legacy);
    await assert.rejects(recover(), { code: 'recovery_required' });
    assert.equal((await world()).lore, '共同模板');
    assert.equal((await read()).transactions.at(-1).status, 'recovery_required');
  });
}

test('an interrupted legacy rollback verifies already restored and pending resources together', async t => {
  const { entry, world, reopen, read } = await fixture(t);
  const original = await world();
  await reopen(true);
  await data.writeWorld(entry.dir, { lore: original.lore });
  await recover();
  assert.deepEqual(await world(), original);
  assert.equal((await read()).transactions.at(-1).status, 'rolled_back');
});

test('final readback detects a later restore changing an earlier resource', async t => {
  const { reopen, world, read } = await fixture(t);
  await reopen(true);
  const before = await world();
  const original = data.writeWorld;
  data.writeWorld = (dir, patch) => original(dir, patch.lore ? { ...patch, places: [{ name: '读回不符' }] } : patch);
  try { await assert.rejects(recover(), { code: 'recovery_required' }); }
  finally { data.writeWorld = original; }
  assert.deepEqual(await world(), before);
  assert.match((await read()).transactions.at(-1).rollbackErrors[0], /world:places/);
});

test('a failed WAL commit rolls back the project before reporting the outcome', async t => {
  const { entry, file, prepare, world, read } = await fixture(t);
  const staged = await prepare(true);
  const before = await world();
  const rename = fs.rename;
  let count = 0;
  fs.rename = (from, to) => {
    if (to === file && ++count === 2) throw new Error('模拟日志落盘失败');
    return rename(from, to);
  };
  try { await assert.rejects(applyPrepared(entry, staged), /模拟日志落盘失败/); }
  finally { fs.rename = rename; }
  assert.deepEqual(await world(), before);
  const tx = (await read()).transactions.at(-1);
  assert.equal(tx.status, 'rolled_back');
  assert.equal(tx.committedAt, undefined);
});

test('project identity is rechecked on an approved write', async t => {
  const { entry, prepare, world } = await fixture(t);
  const wrong = { ...entry, id: 'another-novel' };
  await assert.rejects(applyPrepared(wrong, await prepare()), { code: 'recovery_required' });
  assert.equal((await world()).lore, '旧甲');
});

for (const [before, after, legacy] of [
  [null, 'null', false], [null, '', true], ['null', null, true], ['', null, false],
]) {
  test(`${legacy ? 'legacy' : 'current'} chapter recovery distinguishes ${JSON.stringify(before)} → ${JSON.stringify(after)}`, async t => {
    const { entry, interrupt, read } = await fixture(t);
    const name = 'chapter-001.md', resourceRef = 'chapter:' + name;
    const change = { resourceRef, mode: 'create', content: after };
    if (before !== null) {
      await data.writeChapterWithMeta(entry.dir, name, before, {}, { baseContent: '' });
      change.mode = 'delete';
      change.baseHash = (await readResource(entry, resourceRef)).sourceHash;
    }
    await interrupt(await prepareChanges(entry, { changes: [change], reason: '验证存在状态' }), null, legacy);
    await recover();
    if (before === null) await assert.rejects(readResource(entry, resourceRef), { code: 'ENOENT' });
    else assert.equal((await readResource(entry, resourceRef)).content, before);
    assert.equal((await read()).transactions.at(-1).status, 'rolled_back');
  });
}

for (const legacy of [true, false]) {
  test(`${legacy ? 'legacy' : 'current'} deletion cannot overwrite a new chapter containing literal null`, async t => {
    const { entry, interrupt } = await fixture(t);
    const name = 'chapter-001.md', resourceRef = 'chapter:' + name;
    await data.writeChapterWithMeta(entry.dir, name, '原文', {}, { baseContent: '' });
    const change = { resourceRef, mode: 'delete', baseHash: (await readResource(entry, resourceRef)).sourceHash };
    await interrupt(await prepareChanges(entry, { changes: [change], reason: '删除' }), null, legacy);
    await data.writeChapterWithMeta(entry.dir, name, 'null', {}, { baseContent: '' });
    await assert.rejects(recover(), { code: 'recovery_required' });
    assert.equal((await readResource(entry, resourceRef)).content, 'null');
  });
}

test('release failure after a successful project commit does not create a false rollback receipt', async t => {
  const { entry, prepare, read, world } = await fixture(t);
  const staged = await prepare();
  const locks = require('proper-lockfile');
  const original = locks.lock;
  locks.lock = async (file, ...args) => {
    const release = await original(file, ...args);
    if (file.includes('mutation-service')) return release;
    return async () => {
      await release();
      throw new Error('模拟释放项目锁失败');
    };
  };
  try { await assert.rejects(applyPrepared(entry, staged), /模拟释放项目锁失败/); }
  finally { locks.lock = original; }
  assert.equal((await world()).lore, '共同模板');
  assert.equal((await read()).transactions.at(-1).status, 'committed');
});

test('a failed baseline read leaves the entire recovery batch untouched', async t => {
  const { world, reopen, read } = await fixture(t);
  await reopen(true);
  const before = await world();
  const original = data.readWorld;
  data.readWorld = (dir, options) => {
    if (options?.fields.includes('lore')) throw Object.assign(new Error('模拟读取失败'), { code: 'EIO' });
    return original(dir, options);
  };
  try { await assert.rejects(recover(), { code: 'recovery_required' }); }
  finally { data.readWorld = original; }
  assert.deepEqual(await world(), before);
  assert.match((await read()).transactions.at(-1).rollbackErrors[0], /模拟读取失败/);
});

test('cancellation after WAL preparation never starts the approved write', async t => {
  const { entry, prepare, world, read } = await fixture(t);
  let checks = 0;
  await assert.rejects(applyPrepared(entry, await prepare(), {
    assertCurrent() {
      if (++checks > 1) throw Object.assign(new Error('模拟撤销'), { code: 'turn_interrupted' });
    },
  }), { code: 'turn_interrupted' });
  assert.equal((await world()).lore, '旧甲');
  assert.equal((await read()).transactions.at(-1).status, 'rolled_back');
});
