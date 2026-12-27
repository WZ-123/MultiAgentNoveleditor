'use strict';
// One durable promotion decision owns the directory, registry entry and receipt.
// Before that decision cancellation wins. Afterwards recovery only rolls forward.
const fs = require('node:fs/promises');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { paths, generateId } = require('../store/paths');
const { writeJson } = require('../store/jsonStore');
const storage = require('../store/projectTransactions');
const { jsonDigest } = require('../jsonDigest');
const { assertEntityId, assertContainedFile, assertProjectFile, readOptionalProjectText, readProjectText } = require('../store/entityIdentity');
function directory(importId) { return path.join(paths().root, 'import-promotions', assertEntityId(importId)); }
function stateFile(importId) { return path.join(directory(importId), 'state.json'); }
function requestDirectory(importId) { return path.join(paths().root, 'import-promotion-requests', assertEntityId(importId)); }
function failure(message, code = 'recovery_required') { return Object.assign(new Error(message), { code, retryable: true }); }
async function exists(file) { return fs.lstat(file).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; }); }
const ownerPath = path.join('.mana', 'promotion-owner.json');
const manifestPath = path.join('.mana', 'import-manifest.json');
const temporaryPath = (target, id) => path.join(path.dirname(target), `.${path.basename(target)}.import-${id}`);

async function readRecord(root, file) {
  try {
    const raw = await readOptionalProjectText(root, file);
    if (raw === null) return null;
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (cause) {
    throw Object.assign(failure(`提升记录不可读取：${path.basename(file)}`), { cause });
  }
  throw failure(`提升记录格式错误：${path.basename(file)}`);
}

function validateOperation(op, importId) {
  if (op?.schemaVersion !== 1 || op.importId !== importId || typeof op.operationId !== 'string'
      || assertEntityId(op.operationId) !== op.operationId || !['preparing', 'committing', 'committed', 'cancelled'].includes(op.state)) throw failure('提升事务记录身份或版本不匹配');
  // Cancellation can predate the first choice of target.
  if (op.state === 'cancelled' && !op.targetDir && !op.tempDir && !op.result && !op.targetLease) return;
  if (typeof op.targetDir !== 'string' || path.resolve(op.targetDir) !== op.targetDir
      || op.result?.dir !== op.targetDir || typeof op.result.id !== 'string' || assertEntityId(op.result.id) !== op.result.id
      || op.tempDir !== temporaryPath(op.targetDir, op.operationId)
      || (op.targetLease !== undefined && op.targetLease !== targetLease(op))) throw failure('提升事务目录或项目身份不匹配');
  if (op.state === 'committing' || op.state === 'committed') {
    const receipt = op.result.receipt;
    if (receipt?.schemaVersion !== 1 || !matchesOwner(receipt, op) || !/^[a-f0-9]{64}$/u.test(op.manifestHash)
        || receipt.manifestHash !== op.manifestHash) throw failure('提升回执与提交决定不一致');
  }
}

async function readOperation(importId) {
  try {
    const operation = await readRecord(directory(importId), stateFile(importId));
    if (operation) validateOperation(operation, importId);
    return operation;
  } catch (cause) {
    throw Object.assign(failure('提升事务记录损坏，保留现场以待核对'), { invalidRecord: true, cause });
  }
}
async function get(importId) {
  const operation = await storage.exclusive(directory(importId), () => readOperation(importId));
  const run = await new (require('./importRunStore').ImportRunStore)().findByImportId(importId);
  if (!run) return operation;
  return { ...(operation || { importId }), state: run.state === 'cancelled' ? 'cancelled' : run.state === 'completed' ? 'committed' : run.commitDecision ? 'committing' : 'preparing' };
}
async function save(operation) { await writeJson(stateFile(operation.importId), operation); }
function owner(operation) { return { operationId: operation.operationId, importId: operation.importId, projectId: operation.result.id, targetDir: operation.targetDir }; }
function matchesOwner(value, operation) {
  return Object.entries(owner(operation)).every(([key, expected]) => value?.[key] === expected);
}
function targetLease(operation) {
  return path.join(paths().root, 'import-promotion-targets', storage.hash(storage.canonicalRoot(operation.targetDir)));
}
async function checkReservation(root, operation) {
  const reservation = await readRecord(root, path.join(root, 'reservation.json'));
  if (!reservation) return;
  if (reservation.operationId === operation.operationId) {
    if (!matchesOwner(reservation, operation)) throw failure('提升目录保留记录身份不匹配');
    return;
  }
  // A completed/cancelled operation no longer owns a removed formal directory.
  // The target lease prevents that operation changing its terminal state here.
  const previous = await readOperation(reservation.importId);
  if (previous?.result && matchesOwner(reservation, previous) && previous.targetDir === operation.targetDir && ['committed', 'cancelled'].includes(previous.state) && !await exists(operation.targetDir)
    && !(await require('../store/novels').listNovels()).some((n) => path.resolve(n.dir) === operation.targetDir)) {
    await storage.writeFile(path.join(root, 'reservation.json'), null); return;
  }
  throw failure('该目录已由另一份未完成的导入保留，请先恢复或取消该导入', 'resource_name_conflict');
}
async function reserve(root, operation) {
  await checkReservation(root, operation);
  await writeJson(path.join(root, 'reservation.json'), owner(operation));
}
async function releaseReservation(root, operation) {
  const reservation = await readRecord(root, path.join(root, 'reservation.json'));
  if (reservation?.operationId !== operation.operationId) return;
  if (!matchesOwner(reservation, operation)) throw failure('提升目录保留记录身份不匹配');
  await storage.writeFile(path.join(root, 'reservation.json'), null);
}
async function requestCancel(importId) {
  const root = requestDirectory(importId);
  await storage.transaction(root, () => writeJson(path.join(root, 'cancel.json'), { importId, requestedAt: new Date().toISOString() }));
}
async function assertActive(operation, signal, authority) {
  const run = await authority.read();
  if (run.commitDecision) return;
  if (run.state === 'cancelled') throw failure('导入已取消', 'cancelled');
  if (signal?.aborted) throw signal.reason || failure('导入已取消', 'cancelled');
}
async function readOwner(root, operation) {
  const marker = await readRecord(root, path.join(root, ownerPath));
  if (marker && !matchesOwner(marker, operation)) throw failure('提升目录身份不匹配，保留现场以待核对');
  return marker;
}
async function assertBootstrapOnly(root, operation) {
  // A crash can precede the first owner-marker rename. Only the exact initial
  // marker intent is recoverable without that marker; user files are never owned.
  await assertContainedFile(root, path.join(root, ownerPath));
  if ((await fs.readdir(root)).some((n) => n !== '.mana')) throw failure('临时目录包含未归属文件');
  const metadata = await fs.readdir(path.join(root, '.mana'));
  if (metadata.some((n) => !['transactions', 'storage.lock'].includes(n))) throw failure('临时目录缺少可验证身份');
  const journals = path.join(root, '.mana', 'transactions');
  const lock = path.join(root, '.mana', 'storage.lock');
  if (await assertContainedFile(root, lock) && (await fs.readdir(lock)).length) throw failure('临时目录锁包含未归属文件');
  if (!await assertContainedFile(root, journals)) return;
  for (const name of await fs.readdir(journals)) {
    const tx = await readRecord(root, path.join(journals, name));
    if (tx?.root !== storage.canonicalRoot(root) || typeof tx.id !== 'string' || name !== storage.hash(tx.id) + '.json'
        || !Array.isArray(tx.entries) || !tx.entries.length) throw failure('临时目录初始日志不可验证');
    for (const entry of tx.entries) {
      const bytes = JSON.stringify(owner(operation));
      const expected = entry.encoding === 'base64' ? Buffer.from(bytes).toString('base64') : bytes;
      if (entry.relative !== ownerPath || entry.before !== null || entry.after !== expected) throw failure('临时目录日志不属于身份标记初始化');
    }
  }
}
// Before a manifest is complete only the owner's marker, actual copies and
// the staging writer's deterministic transformations belong to this attempt.
async function verifyPartialCopy(operation, { sourceDir, isPreparedCopy }) {
  const root = operation.tempDir;
  if (!sourceDir || path.basename(sourceDir) !== operation.importId
      || !(await assertContainedFile(paths().root, sourceDir))?.isDirectory()) throw failure('缺少可验证的暂存来源');
  const sourceNovel = Buffer.from(await readProjectText(sourceDir, path.join(sourceDir, 'novel.json')));
  require('../store/novels').validateNovelMetadata(JSON.parse(sourceNovel), { expectedId: operation.importId, file: path.join(sourceDir, 'novel.json') });
  await walkFiles(root, async (relative, file) => {
    if (relative === ownerPath) return;
    const sourceFile = path.join(sourceDir, relative);
    const source = relative === 'novel.json' ? sourceNovel
      : await assertProjectFile(sourceDir, sourceFile) ? await fs.readFile(sourceFile) : null;
    const target = await fs.readFile(file);
    if (source?.equals(target)) return;
    if (relative === '.mana-project') await require('../store/novels').readNovelMetadata(root, { expectedId: operation.result.id });
    if (!isPreparedCopy?.(relative, source, target, operation, sourceNovel)) throw failure(`临时目录包含未归属文件：${relative}`);
  });
}

async function cleanTemporary(operation, authority) {
  const root = operation.tempDir;
  if (!root || !await exists(root)) return;
  if (!(await fs.lstat(root)).isDirectory()) throw failure('提升临时目录不合法');
  if ((await fs.readdir(root)).length) {
    if (!await readOwner(root, operation)) await assertBootstrapOnly(root, operation);
    await storage.exclusive(root, async () => {
      if (!await readOwner(root, operation)) return assertBootstrapOnly(root, operation);
      if (await exists(path.join(root, manifestPath))) return verify(root, operation);
      await verifyPartialCopy(operation, authority);
    });
  }
  await fs.rm(root, { recursive: true, force: true });
}

async function verify(root, operation, readResources = true) {
  try {
    if (!await readOwner(root, operation)) throw failure('提升目录缺少归属标记');
    const manifest = await readRecord(root, path.join(root, manifestPath));
    if (manifest?.schemaVersion !== 2 || manifest.operationId !== operation.operationId
        || Object.entries(owner(operation)).some(([key, expected]) => Object.hasOwn(manifest, key) && manifest[key] !== expected)
        || !Array.isArray(manifest.resources)
        || (operation.manifestHash && jsonDigest(manifest.resources) !== operation.manifestHash)) throw failure('提升清单身份不匹配');
    await require('../store/novels').readNovelMetadata(root, { expectedId: operation.result.id });
    const marker = await readRecord(root, path.join(root, '.mana-project'));
    if (marker?.type !== 'novel' || marker.version !== 1 || marker.id !== operation.result.id) throw failure('提升项目标记身份不匹配');
    if (!readResources) return;
    const expected = new Map(manifest.resources.map(resource => [resource.path, resource]));
    if (expected.size !== manifest.resources.length || !['novel.json', '.mana-project', ownerPath].every(key => expected.has(key))) throw failure('提升清单不完整');
    await walkFiles(root, async (relative, file) => {
      if (relative === manifestPath) return;
      const resource = expected.get(relative);
      if (!resource) throw failure(`提升目录包含清单外资源：${relative}`);
      const bytes = await fs.readFile(file);
      if (bytes.length !== resource.bytes || storage.hash(bytes) !== resource.hash) throw failure(`提升资源已发生外部修改：${relative}`);
      expected.delete(relative);
    });
    if (expected.size) throw failure(`提升资源缺失：${expected.keys().next().value}`);
  } catch (cause) {
    if (cause.code === 'recovery_required') throw cause;
    throw Object.assign(failure('提升项目不可验证，保留现场以待核对'), { cause });
  }
}

// Walk actual files once. A manifest path never grants permission to read a
// different file, and equal bytes do not confer ownership of a hard link.
async function walkFiles(root, visit, dir = root) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await assertContainedFile(root, file);
      await walkFiles(root, visit, file);
    } else {
      await assertProjectFile(root, file);
      await visit(path.relative(root, file), file);
    }
  }
}
async function rollForward(operation, complete, targetRoot) {
  if (!['committed', 'committing'].includes(operation.state)) throw failure('提升尚未作出提交决定');
  await reserve(targetRoot, operation);
  if (!await exists(operation.targetDir)) {
    await verify(operation.tempDir, operation);
    await fs.rename(operation.tempDir, operation.targetDir);
    const handle = await fs.open(path.dirname(operation.targetDir), 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  }
  // The registry and its receipt are one atomic save. Once published, domain
  // edits are newer user work, not an excuse to replay the original manifest.
  const novels = require('../store/novels');
  const entry = (await novels.listNovels()).find((n) => n.id === operation.result.id && path.resolve(n.dir) === operation.targetDir);
  const published = isDeepStrictEqual(entry?.importPromotionReceipt, operation.result.receipt);
  if (entry?.importPromotionReceipt && !published) throw failure('登记回执与提升决定不一致');
  await verify(operation.targetDir, operation, !published);
  if (!published) await novels.importExistingNovel(operation.targetDir, { allowMove: false, expectedIdentity: operation.result.id, promotionReceipt: operation.result.receipt });
  await complete(operation.importId);
  operation.state = 'committed';
  await save(operation);
  await releaseReservation(targetRoot, operation);
  return operation.result;
}
async function commit(importId, options, prepare, complete, authority) {
  try { return await storage.exclusive(directory(importId), async () => {
    let operation = await readOperation(importId);
    const run = await authority.read();
    if (run.state === 'cancelled') throw failure('导入已取消', 'cancelled');
    if (run.commitDecision) {
      if (run.commitDecision.kind !== 'promotion') throw failure('提交类型不匹配');
      const decision = run.commitDecision.operation;
      validateOperation(decision, importId);
      if (decision.operationId !== run.commitDecision.id || !['committing', 'committed'].includes(decision.state)
          || (operation && (!operation.result || !matchesOwner(owner(operation), decision)))
          || (operation?.result?.receipt && !isDeepStrictEqual(operation.result.receipt, decision.result.receipt))) throw failure('提升检查点与提交决定不一致');
      operation = { ...decision };
    } else if (operation && ['committing', 'committed'].includes(operation.state)) {
      // One-time adoption of a legacy irreversible decision, through the same
      // authority command. Its physical ownership is verified during recovery.
      await authority.decide(operation);
    }
    if (operation?.state === 'cancelled') throw failure('导入已取消', 'cancelled');
    if (operation && options.dir && path.resolve(options.dir) !== operation.targetDir) {
      await assertActive(operation, options.abortSignal, authority);
      if (operation.state !== 'preparing') throw failure('提升目标与已保存事务不一致', 'import_target_mismatch');
      await cleanTemporary(operation, authority);
      await storage.exclusive(targetLease(operation), () => releaseReservation(targetLease(operation), operation));
      const targetDir = path.resolve(options.dir);
      operation.targetDir = targetDir; operation.result.dir = targetDir;
      delete operation.targetLease;
      operation.tempDir = temporaryPath(targetDir, operation.operationId);
      await save(operation);
    }
    if (!operation) {
      if (!options.dir || typeof options.dir !== 'string') throw new Error('promotion target directory is required');
      const targetDir = path.resolve(options.dir), operationId = `promotion-${randomUUID()}`;
      operation = { schemaVersion: 1, operationId, importId, state: 'preparing', targetDir,
        tempDir: temporaryPath(targetDir, operationId),
        result: { id: generateId('novel'), title: options.title || null, dir: targetDir } };
      await assertActive(operation, options.abortSignal, authority);
      await save(operation);
    }
    // Cooperating imports of different sources serialize on the target too.
    const targetLock = targetLease(operation);
    operation.targetLease = targetLock;
    return storage.exclusive(targetLock, async () => {
      if (['committing', 'committed'].includes(operation.state)) return rollForward(operation, complete, targetLock);
      await assertActive(operation, options.abortSignal, authority);
      await checkReservation(targetLock, operation);
      if (await exists(operation.targetDir)) throw failure('promotion target already exists', 'resource_name_conflict');
      if ((await require('../store/novels').listNovels()).some((n) => path.resolve(n.dir) === operation.targetDir)) throw failure('promotion target conflicts with a registered project', 'resource_name_conflict');
      await cleanTemporary(operation, authority);
      const resources = await prepare(importId, operation, options.abortSignal);
      operation.manifestHash = jsonDigest(resources);
      await assertActive(operation, options.abortSignal, authority);
      await reserve(targetLock, operation);
      operation.state = 'committing';
      operation.result.receipt = { schemaVersion: 1, operationId: operation.operationId, importId, projectId: operation.result.id,
        targetDir: operation.targetDir, manifestHash: operation.manifestHash, committedAt: new Date().toISOString() };
      // The run command is the only commit/cancel arbiter. This file is an
      // execution checkpoint; a crash here is recovered from the run decision.
      await authority.decide(operation);
      await save(operation);
      return rollForward(operation, complete, targetLock);
    });
  }); } catch (error) { throw error; }
}
async function cleanup(importId, authority) {
  return storage.exclusive(directory(importId), async () => {
    const run = await authority.read();
    if (run.commitDecision || run.state !== 'cancelled') throw failure('清理缺少权威取消决定');
    const operation = await readOperation(importId);
    if (operation && ['committing', 'committed'].includes(operation.state)) throw failure('已有提升提交决定，不能清理');
    if (operation?.targetDir) {
      await cleanTemporary(operation, authority);
      await storage.exclusive(targetLease(operation), () => releaseReservation(targetLease(operation), operation));
    }
    await save({ ...(operation || { schemaVersion: 1, importId, operationId: `promotion-${randomUUID()}` }), state: 'cancelled' });
  });
}
module.exports = { commit, cleanup, get, owner, requestCancel, savedOperation: (id) => storage.exclusive(directory(id), () => readOperation(id)) };
