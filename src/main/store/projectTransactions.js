'use strict';

// The storage boundary, shared by ordinary saves and reviewed batch plans.
// The project lock covers read/modify/write, not just the final rename. A durable
// intent is recorded before each attempted write; recovery only owns those intents.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const lockfile = require('proper-lockfile');
const { assertContainedFile, assertProjectFile, readProjectText, readOptionalProjectText } = require('./entityIdentity');
const { chapterIdentityKey: fileKey } = require('./resourceIdentity');
const { rawAtomicWriteFile } = require('./atomicFile');
const context = new AsyncLocalStorage();
const leases = new AsyncLocalStorage();
const roots = new Map(), rootAliases = new Map(), tails = new Map();
function canonicalRoot(root) { try { return require('node:fs').realpathSync(root); } catch (e) { if (e.code !== 'ENOENT') throw e; const absolute = path.resolve(root); const parent = path.dirname(absolute); return parent === absolute ? absolute : path.join(canonicalRoot(parent), path.basename(absolute)); } }
function canonicalFile(file) { return path.join(canonicalRoot(path.dirname(file)), path.basename(file)); }
const hash = (v) => v === null ? 'missing' : crypto.createHash('sha256').update(v).digest('hex');
function planFingerprint(plan) { return require('../jsonDigest').jsonDigest(plan.changes.map(({ relative, beforeHash, after }) => ({ relative, beforeHash, after }))); }
async function read(file, encoding = 'utf8') { try { return await fs.readFile(file, encoding); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
// Match path.relative's case handling without changing the actual disk path.
const rootKey = process.platform === 'win32' ? dir => dir.toLowerCase() : dir => dir;
function registerRoot(root) {
  const canonical = canonicalRoot(root);
  roots.set(rootKey(canonical), canonical);
  rootAliases.set(rootKey(path.resolve(root)), canonical);
}
function within(root, file) { const r = path.relative(root, file); return !!r && !r.startsWith('..') && !path.isAbsolute(r); }
async function rootFor(file) {
  // Prefer the closest registered alias over any canonical fallback. Lookup
  // depends only on the depth of this file, not on previously opened projects.
  let known;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const key = rootKey(dir);
    const alias = rootAliases.get(key);
    if (alias && within(dir, file)) {
      await assertContainedFile(dir, file);
      return alias;
    }
    if (!known && roots.has(key) && within(dir, file)) known = roots.get(key);
    if (dir === path.dirname(dir)) break;
  }
  if (known) return known;
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    try { if ((await fs.stat(path.join(dir, '.mana'))).isDirectory()) { await assertContainedFile(dir, file); registerRoot(dir); return canonicalRoot(dir); } } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return null;
}
function journalFile(root, id) { return path.join(root, '.mana', 'transactions', `${hash(id)}.json`); }
async function persist(tx) { await rawAtomicWriteFile(journalFile(tx.root, tx.id), JSON.stringify(tx, null, 2)); }
async function put(file, value, options) {
  if (value !== null) return rawAtomicWriteFile(file, value, options);
  try { await fs.unlink(file); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  try { const directory = await fs.open(path.dirname(file), 'r'); try { await directory.sync(); } finally { await directory.close(); } } catch (e) { if (!['EINVAL', 'ENOTSUP', 'EPERM', 'EISDIR'].includes(e.code)) throw e; }
}
function targetKey(file, stat) {
  return stat?.ino ? `file:${stat.dev}:${stat.ino}` : `name:${fileKey(file)}`;
}

function journalBytes(value, encoding) {
  if (value === null) return null;
  if (typeof value !== 'string' || !value.isWellFormed()) throw new Error('invalid journal bytes');
  if (encoding === undefined) return Buffer.from(value, 'utf8'); // Legacy text.
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('invalid journal base64');
  return bytes;
}

async function needsRestore(root, step) {
  const { file, entry, beforeHash, afterHash } = step;
  await assertProjectFile(root, file);
  const current = hash(await read(file, null));
  if (current === beforeHash) return false;
  if (current === afterHash && entry.state !== 'restored') return true;
  throw new Error(`恢复遇到外部修改：${entry.relative}`);
}

// Repeated writes form a chain. Only the last outstanding write for each
// target is visible on disk; an interrupted undo can already show its before.
async function prepareRollback(tx, claimed = new Set()) {
  const targets = new Map(), steps = [];
  let restored = false;
  for (const entry of tx.entries) {
    if (!['intent', 'applied', 'restored'].includes(entry?.state)
      || (entry.encoding !== undefined && entry.encoding !== 'base64')
      || typeof entry.relative !== 'string' || !entry.relative) throw new Error('invalid journal entry');
    if (entry.state === 'restored') {
      if (tx.state !== 'rolling_back') throw new Error('invalid journal state');
      restored = true;
    } else if (restored) throw new Error('invalid undo order');
    const file = path.resolve(tx.root, entry.relative);
    if (path.win32.isAbsolute(entry.relative) || path.relative(tx.root, file) !== entry.relative
      || /^\.mana[\\/]transactions(?:[\\/]|$)/i.test(entry.relative)) {
      throw new Error('invalid journal target');
    }
    const key = targetKey(file, await assertProjectFile(tx.root, file));
    const before = journalBytes(entry.before, entry.encoding);
    const beforeHash = hash(before), afterHash = hash(journalBytes(entry.after, entry.encoding));
    const prior = targets.get(key);
    if (beforeHash === afterHash || (prior ? prior.afterHash !== beforeHash : claimed.has(key))) {
      throw new Error('inconsistent journal history');
    }
    claimed.add(key);
    const step = { entry, file, before, beforeHash, afterHash };
    targets.set(key, { afterHash, visible: restored && prior ? prior.visible : step });
    if (!restored) steps.push(step);
  }
  for (const { visible } of targets.values()) await needsRestore(tx.root, visible);
  return steps.reverse();
}

async function rollback(tx, steps) {
  steps ??= await prepareRollback(tx);
  tx.state = 'rolling_back'; await persist(tx);
  for (const step of steps) {
    if (await needsRestore(tx.root, step)) {
      await put(step.file, step.before);
      if (hash(await read(step.file, null)) !== step.beforeHash) throw new Error('rollback readback mismatch');
    }
    step.entry.state = 'restored'; await persist(tx);
  }
  tx.state = 'rolled_back'; await persist(tx);
}
async function recoverCanonical(root) {
  try {
    const directory = path.join(root, '.mana', 'transactions');
    if (!await assertContainedFile(root, directory)) return;
    const pending = [], claimed = new Set();
    for (const name of (await fs.readdir(directory)).filter(n => n.endsWith('.json')).sort()) {
      const tx = JSON.parse(await readProjectText(root, path.join(directory, name)));
      if (!Array.isArray(tx?.entries) || typeof tx.root !== 'string'
        || !(path.posix.isAbsolute(tx.root) || path.win32.isAbsolute(tx.root))
        || typeof tx.id !== 'string' || !tx.id || name !== `${hash(tx.id)}.json`) {
        throw new Error('transaction identity mismatch');
      }
      if (['committed', 'rolled_back'].includes(tx.state)) continue;
      if (tx.root !== root) throw new Error('transaction identity mismatch');
      if (tx.schemaVersion !== 1 || !['prepared', 'writing', 'rolling_back'].includes(tx.state)) {
        throw new Error('invalid journal state');
      }
      pending.push({ tx, steps: await prepareRollback(tx, claimed) });
    }
    for (const { tx, steps } of pending) await rollback(tx, steps);
  } catch (error) {
    throw Object.assign(error, { code: 'recovery_required' });
  }
}
async function recover(root) { return recoverCanonical(canonicalRoot(root)); }
async function locked(root, fn) {
  // Keep the caller's alias as well as the canonical identity. Otherwise a
  // registered parent alias can capture a child scope's first managed write.
  registerRoot(root); root = canonicalRoot(root);
  const active = context.getStore()?.get(root)?.tx;
  if (active) return fn(active);
  if (leases.getStore()?.get(root)?.active) return fn(null);
  const prev = tails.get(root) || Promise.resolve();
  let releaseQueue; const gate = new Promise((r) => { releaseQueue = r; });
  const tail = prev.then(() => gate); tails.set(root, tail);
  await prev;
  let releaseDisk;
  const token = { active: true };
  try {
    await assertContainedFile(root, path.join(root, '.mana', 'storage'));
    await fs.mkdir(path.join(root, '.mana'), { recursive: true });
    releaseDisk = await lockfile.lock(path.join(root, '.mana', 'storage'), { realpath: false, retries: { retries: 100, minTimeout: 20, maxTimeout: 200 }, stale: 10000 });
    await recoverCanonical(root);
    return await leases.run(new Map([...(leases.getStore() || []), [root, token]]), () => fn(null));
  } finally {
    token.active = false;
    try { if (releaseDisk) await releaseDisk(); }
    finally { releaseQueue(); if (tails.get(root) === tail) tails.delete(root); }
  }
}
async function transaction(root, fn, options = {}) {
  return locked(root, async (active) => {
    if (active) return fn(active);
    const tx = { schemaVersion: 1, id: options.id || crypto.randomUUID(), root: canonicalRoot(root), state: 'prepared', fingerprint: options.fingerprint || null, entries: [] };
    const previous = options.id ? await readOptionalProjectText(tx.root, journalFile(tx.root, tx.id)) : null;
    if (previous) {
      const old = JSON.parse(previous);
      if (old.fingerprint !== tx.fingerprint) throw new Error('transaction id reused with different content');
      if (old.root !== tx.root || old.id !== tx.id) throw new Error('transaction identity mismatch');
      if (old.state === 'committed') return old.result;
    }
    // A -> B -> A must reuse A's journal. Copy the map for each async branch,
    // sharing the lifetime of each inherited transaction across descendants.
    const owner = { tx };
    const transactions = new Map(context.getStore()).set(tx.root, owner);
    return context.run(transactions, async () => {
      try {
        const result = await fn(tx);
        tx.state = 'committed'; if (options.id) tx.result = result;
        if (tx.entries.length || options.id) await persist(tx);
        if (tx.entries.length && !options.id) await fs.unlink(journalFile(tx.root, tx.id)).catch(() => {});
        return result;
      } catch (error) {
        if (tx.entries.length) {
          try { await rollback(tx); } catch (failure) { error.code = 'recovery_required'; error.recoveryError = failure.message; }
        }
        throw error;
      } finally {
        owner.tx = null;
      }
    });
  });
}
async function writeFile(file, value, options = {}) {
  const original = path.resolve(file);
  const root = await rootFor(original);
  file = canonicalFile(original);
  if (!root) return put(file, value, options);
  return transaction(root, tx => writeInTransaction(tx, file, value, options));
}

// Compare the actual bytes, including malformed UTF-8. The review hash must
// still match when the file becomes the rollback baseline, not just at preflight.
async function reviewedBaseline(root, file, change) {
  const stat = await assertProjectFile(root, file);
  const bytes = await read(file, null);
  if (hash(bytes) !== change.beforeHash) {
    throw Object.assign(new Error(`审阅后资源已变化，请重新审阅：${change.relative}`), { code: 'stale_import_review', retryable: true });
  }
  return { stat, bytes };
}

async function writeInTransaction(tx, file, value, options, review) {
  if (!review) await assertContainedFile(tx.root, file);
  const before = review ? (await reviewedBaseline(tx.root, file, review)).bytes : await read(file, null);
  const after = value === null ? null : Buffer.isBuffer(value) ? value : Buffer.from(String(value), options.encoding || 'utf8');
  const afterHash = hash(after);
  if ((review?.beforeHash ?? hash(before)) === afterHash) return { path: file, bytes: after?.length || 0, contentHash: afterHash };
  const entry = { relative: path.relative(tx.root, file), before: before?.toString('base64') ?? null, after: after?.toString('base64') ?? null, encoding: 'base64', state: 'intent' };
  tx.entries.push(entry); tx.state = 'writing'; await persist(tx);
  const receipt = await put(file, after, options);
  if (hash(await read(file, null)) !== afterHash) throw new Error('storage readback mismatch');
  entry.state = 'applied'; await persist(tx);
  return receipt;
}

async function commitPlan(root, plan) {
  root = canonicalRoot(root);
  for (const c of plan.changes) if (hash(c.before) !== c.beforeHash) throw new Error('plan baseline hash mismatch');
  const fingerprint = planFingerprint(plan);
  return transaction(root, async tx => {
    const targets = new Set(), resources = [];
    for (const change of plan.changes) {
      const file = path.resolve(root, change.relative);
      const { stat } = await reviewedBaseline(root, file, change);
      // Existing files have a physical identity even under a different spelling.
      // For new files use the same portable name comparison as project creation.
      const key = targetKey(file, stat);
      if (targets.has(key)) throw new Error('duplicate plan resource');
      targets.add(key);
    }
    for (const c of plan.changes) {
      const receipt = await writeInTransaction(tx, path.resolve(root, c.relative), c.after, {}, c);
      const afterHash = receipt?.contentHash ?? hash(null);
      resources.push({ path: c.relative, beforeHash: c.beforeHash, afterHash, changed: c.beforeHash !== afterHash });
    }
    return { schemaVersion: 2, planId: plan.id, written: resources.filter((c) => c.changed).length, preserved: resources.filter((c) => !c.changed).length, resources, committedAt: new Date().toISOString() };
  }, { id: plan.id, fingerprint });
}
async function appendFile(file, value) {
  const original = path.resolve(file);
  const root = await rootFor(original);
  file = canonicalFile(original);
  if (!root) { await fs.mkdir(path.dirname(file), { recursive: true }); return fs.appendFile(file, value, 'utf8'); }
  return transaction(root, async () => writeFile(file, (await read(file) || '') + value));
}

// Keep the lease until every started read settles, even when one fails.
async function finishReads(reads) {
  try { return await Promise.all(reads); }
  catch (error) {
    await Promise.allSettled(reads);
    throw error;
  }
}

// A durable business protocol may commit several journaled decisions under one
// lease. A later step's failure must not roll back a committed earlier decision.
async function exclusive(root, fn) { return locked(root, () => fn()); }
async function committedReceipt(root, plan) {
  return exclusive(root, async () => {
    root = canonicalRoot(root);
    const text = await readOptionalProjectText(root, journalFile(root, plan.id));
    if (!text) return null;
    const tx = JSON.parse(text);
    const fingerprint = planFingerprint(plan);
    if (tx.root !== root || tx.id !== plan.id || tx.fingerprint !== fingerprint) throw Object.assign(new Error('已提交计划的身份不匹配'), { code: 'recovery_required', retryable: true });
    return tx.state === 'committed' ? tx.result : null;
  });
}
module.exports = { appendFile, transaction, exclusive, finishReads, committedReceipt, commitPlan, writeFile, registerRoot, recover, read, hash, canonicalRoot };
