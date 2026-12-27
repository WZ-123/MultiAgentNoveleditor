'use strict';

/**
 * Staging Project — temporary novel projects for imported external files.
 *
 * Storage: <userData>/import-staging/<importId>/
 * Structure mirrors a full novel project (chapters/, characters/, world/, etc.)
 *
 * Lifecycle:
 *   1. createStagingProject() — creates temp project from parsed chapters
 *   2. getStagingProject() / listStagingProjects() — read
 *   3. markDiscarded() — marks an already cancelled/completed run as discarded
 *   4. cleanupExpiredProjects() — deletes projects past expiry
 *   5. executePromotion() — publishes the reviewed staging project under run authority
 */

const fs = require('node:fs').promises;
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { isUtf8 } = require('node:buffer');
const { assertContainedFile, assertProjectFile, assertEntityId, listCharacterFiles, readProjectText, readOptionalProjectText } = require('../store/entityIdentity');
const { readNovelMetadata } = require('../store/novels');
const { normalizeCharacter, parsePlacesDocument, validateOutlineNodes } = require('../store/novelData');
const { paths, generateId, novelPaths } = require('../store/paths');
const { parseJsonl, writeJson } = require('../store/jsonStore');
const storage = require('../store/projectTransactions');
const { contentHashExact } = require('../store/resourceIdentity');
const {
  fingerprintFiles,
  trustedFingerprint,
  isSourceFingerprint,
} = require('./sourceFingerprint');

const STAGING_DIR = 'import-staging';
const STAGING_REGISTRY = 'staging-registry.json';
const STAGING_TTL_DAYS = 30;

function stagingRoot() {
  return path.join(paths().root, STAGING_DIR);
}

function projectDir(importId) {
  return path.join(stagingRoot(), assertEntityId(importId));
}

function registryPath() {
  return path.join(stagingRoot(), STAGING_REGISTRY);
}

async function checkedProjectDir(importId) {
  const dir = projectDir(importId);
  // A staging directory belongs to the app, unlike user-selected project aliases.
  await assertContainedFile(paths().root, dir);
  return dir;
}

async function readOptionalObject(root, file) {
  const text = await readOptionalProjectText(root, file);
  if (text === null) return null;
  return parseObject(text, file);
}

function parseObject(text, file) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid staging record: ' + file);
  return value;
}

async function _readRegistry() {
  const registry = await readOptionalObject(paths().root, registryPath()) ?? { projects: [] };
  if (!Array.isArray(registry.projects)) throw new Error('Invalid staging project registry');
  return registry;
}

async function _writeRegistry(registry) {
  await writeJson(registryPath(), registry);
}

function stagingPaths(dir) {
  return { ...novelPaths(dir), sources: path.join(dir, 'sources') };
}

function stagingFolders(np) {
  return [np.chapters, np.characters, np.world, np.outlines, np.timeline, np.assets, np.style, np.factions, np.summaries, np.sources];
}

// ---------- Fingerprint ----------

async function findDuplicateSource(fingerprint) {
  if (!isSourceFingerprint(fingerprint)) return { isDuplicate: false };
  const active = await listStagingProjects(fingerprint);
  const match = active[0];
  if (match) {
    return {
      isDuplicate: true,
      existingImportId: match.id,
      existingTitle: match.title,
      existingImportedAt: match.importedAt,
      fingerprint,
    };
  }
  return { isDuplicate: false, fingerprint };
}

async function checkDuplicateImport(filePaths) {
  return findDuplicateSource(await fingerprintFiles(filePaths));
}

// ---------- CRUD ----------

const chapterFile = i => `chapter-${String(i + 1).padStart(3, '0')}.md`;

async function createStagingProject({ sourceFiles, chapters, metadata, targetNovelId, runId, inputFingerprint }) {
  const fingerprint = sourceFiles?.length && isSourceFingerprint(inputFingerprint)
    ? inputFingerprint
    : trustedFingerprint(sourceFiles || [], { chapters: chapters || [], metadata });
  const registry = await _readRegistry();
  const importId = generateId('import');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + STAGING_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const dir = projectDir(importId);
  await fs.mkdir(stagingRoot(), { recursive: true });
  await fs.mkdir(dir);
  const np = stagingPaths(dir);
  for (const folder of stagingFolders(np)) await fs.mkdir(folder);

  // Write novel.json
  const novelMeta = {
    id: importId,
    title: metadata?.title || '导入的小说',
    schemaVersion: 1,
    activeDagId: null,
    structure: { volumes: [] },
    createdAt: now,
    updatedAt: now,
    importMeta: {
      sourceFiles: sourceFiles || [],
      importedAt: now,
      expiresAt,
      targetNovelId: targetNovelId || null,
      status: 'active', // 'active' | 'discarded' | 'merged' | 'promoted'
      ...(metadata?.importMeta || {}),
      ...(runId ? { runId } : {}),
    },
    fanwork: metadata?.fanwork || { hasFanwork: null, referencedWorks: [] },
  };
  await writeJson(np.novelMeta, novelMeta);
  if (metadata?.importMeta) {
    await writeJson(path.join(np.sources, 'import-source.json'), {
      sourceFiles: sourceFiles || [],
      importMeta: metadata.importMeta,
      writtenAt: now,
    });
  }
  if (metadata?.analysisHints) {
    await fs.writeFile(path.join(np.sources, 'analysis-hints.md'), metadata.analysisHints, 'utf8');
  }

  // Write chapters
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const fileName = chapterFile(i);
    const content = ch.title ? `# ${ch.title}\n\n${ch.content}` : ch.content;
    await fs.writeFile(path.join(np.chapters, fileName), content, 'utf8');
  }

  // Write initial empty files for other domains
  await writeJson(path.join(np.world, 'places.json'), { schemaVersion: 1, places: [] });
  await fs.writeFile(path.join(np.style, 'memory.md'), '', 'utf8');
  await fs.writeFile(path.join(np.world, 'lore.md'), '', 'utf8');

  // Update registry
  registry.projects.push({
    id: importId,
    title: novelMeta.title,
    importedAt: now,
    expiresAt,
    targetNovelId: targetNovelId || null,
    status: 'active',
    sourceFingerprint: fingerprint,
    sourceFiles: sourceFiles || [],
  });
  await _writeRegistry(registry);

  return { importId, novelMeta, chapterCount: chapters.length };
}

async function readStagingMetadata(importId) {
  const dir = await checkedProjectDir(importId);
  return readNovelMetadata(dir, { expectedId: importId, allowMissing: true });
}

async function readChapters(np) {
  if (!await assertContainedFile(np.root, np.chapters)) return [];
  const chapters = [];
  for (const fileName of (await fs.readdir(np.chapters)).sort()) {
    if (!fileName.endsWith('.md')) continue;
    const content = await readProjectText(np.root, path.join(np.chapters, fileName));
    // Raw empty chapters and blank headings both have empty titles.
    const titleMatch = content.match(/^#[ \t]*(.*)\r?\n/);
    chapters.push({
      fileName,
      title: content === '' ? '' : titleMatch ? titleMatch[1].trim() : fileName,
      content: content.slice(titleMatch ? titleMatch[0].length : 0).trim(),
    });
  }
  return chapters;
}

function parseStagingCard(text, file, ids) {
  // Validate stored identity, but keep the original fields in the review.
  const card = JSON.parse(text);
  const character = normalizeCharacter(card, { stored: true });
  if (!character) throw new Error('Invalid staging character: ' + file);
  if (ids.has(character.id)) throw Object.assign(new Error('角色身份对应多个文件：' + character.id), { code: 'ambiguous_entity_identity' });
  ids.add(character.id);
  return card;
}

async function readCharacters(np) {
  const characters = [];
  const ids = new Set();
  for (const file of (await listCharacterFiles(np.root)).sort()) {
    const text = await readProjectText(np.root, path.join(np.characters, file));
    characters.push(parseStagingCard(text, file, ids));
  }
  return characters;
}

async function getStagingProject(importId) {
  const novelMeta = await readStagingMetadata(importId);
  if (!novelMeta) return null;
  const run = await new (require('./importRunStore').ImportRunStore)().findByImportId(importId);
  if (novelMeta.importMeta && run) novelMeta.importMeta.status = projectedStatus(run, novelMeta.importMeta.status);

  const np = novelPaths(projectDir(importId));
  const optional = file => readOptionalProjectText(np.root, file);
  return {
    importId,
    novelMeta,
    worldMeta: await readOptionalObject(np.root, np.worldMeta),
    analysis: await readOptionalObject(np.root, path.join(np.mana, 'analysis-summary.json')),
    chapters: await readChapters(np),
    characters: await readCharacters(np),
    world: {
      lore: await optional(np.worldLore) ?? '',
      places: parsePlacesDocument(await optional(np.worldPlaces)).places,
    },
    outline: await optional(np.outlineMaster) ?? await optional(np.outlineMain) ?? '',
    styleMemory: await optional(np.styleMemory) ?? '',
  };
}

async function listStagingProjects(fingerprint) {
  const registry = await _readRegistry();
  const store = new (require('./importRunStore').ImportRunStore)();
  const candidates = (registry.projects || []).filter((p) => fingerprint === undefined || p.sourceFingerprint === fingerprint);
  const runs = await store.findByImportIds(candidates.map((p) => p.id));
  const projects = await Promise.all(candidates.map(async (p) => {
    const run = runs.get(p.id);
    const project = { ...p, status: projectedStatus(run, p.status) };
    if (project.status === 'active' && !run && !isSourceFingerprint(p.sourceFingerprint)) {
      // Unclaimed eligibility is optional; unreadable legacy metadata must not hide this row.
      const saved = await readStagingMetadata(p.id).catch(() => null);
      if (saved && !saved.importMeta?.runId) project.unclaimed = true;
    }
    return project;
  }));
  return projects
    .filter((p) => p.status === 'active')
    .sort((a, b) => new Date(b.importedAt) - new Date(a.importedAt));
}
function projectedStatus(run, fallback) {
  return run?.state === 'cancelled' ? 'cancelled' : run?.state === 'completed' ? run.targetNovelId ? 'merged' : 'promoted' : fallback;
}

async function updateStagingStatus(importId, status) {
  const registry = await _readRegistry();
  const project = registry.projects.find(entry => entry.id === importId);
  if (!project) return false;
  const dir = await checkedProjectDir(importId);
  return storage.transaction(dir, async () => {
    const meta = await readNovelMetadata(dir, { expectedId: importId, allowMissing: status === 'discarded' });
    if (meta) {
      if (!meta.importMeta || typeof meta.importMeta !== 'object' || Array.isArray(meta.importMeta)) throw new Error('staging metadata is missing');
      meta.importMeta.status = status;
      await writeJson(path.join(dir, 'novel.json'), meta);
    }
    project.status = status;
    await _writeRegistry(registry);
    return true;
  });
}

function expired(entry) {
  if (typeof entry?.id !== 'string' || !/^import-[a-z0-9]+-[a-z0-9]+$/u.test(entry.id) || !['active', 'merged', 'promoted', 'discarded'].includes(entry.status)) return false;
  const start = Date.parse(entry.importedAt), end = Date.parse(entry.expiresAt);
  return end > start && new Date(start).toISOString() === entry.importedAt && new Date(end).toISOString() === entry.expiresAt
    && (entry.status === 'discarded' || end < Date.now());
}

async function registeredProjectOverlaps(dir) {
  const file = paths().novelsRegistry;
  await assertProjectFile(paths().root, file);
  const root = storage.canonicalRoot(dir);
  return (await require('../store/novels').listNovels()).some(({ dir: other }) => {
    const target = storage.canonicalRoot(other);
    return root === target || target.startsWith(root + path.sep) || root.startsWith(target + path.sep);
  });
}

function cleanupIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeMs];
}

// Staging has no general attachment inventory. A file outside the import
// writers' output means we cannot prove ownership of the whole directory.
async function cleanupSnapshot(entry) {
  const root = await checkedProjectDir(entry.id);
  const stat = await assertContainedFile(paths().root, root);
  if (!stat?.isDirectory() || await registeredProjectOverlaps(root)) return null;
  const meta = await readNovelMetadata(root, { expectedId: entry.id, allowMissing: true });
  const imported = meta?.importMeta;
  if (!imported || !['status', 'importedAt', 'expiresAt', 'targetNovelId', 'sourceFiles'].every(key => isDeepStrictEqual(entry[key], imported[key]))) return null;

  const np = stagingPaths(root);
  const folders = new Set([...stagingFolders(np), np.mana, ...['analysis-sources', 'reviews', 'transactions'].map(name => path.join(np.mana, name))]);
  const fixed = new Set([np.novelMeta, np.worldLore, np.worldPlaces, np.styleMemory, np.charactersIndex,
    path.join(np.sources, 'analysis-hints.md'), path.join(np.sources, 'import-source.json')]);
  const files = new Map(), dirs = [];
  const receipts = new Set(), generated = [];
  async function visit(dir) {
    const names = (await fs.readdir(dir)).sort();
    if (dir === np.chapters) {
      const chapters = new Set(names);
      if (names.some((_, i) => !chapters.has(chapterFile(i)))) return false;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const info = await assertContainedFile(root, file);
      if (!info || info.dev !== stat.dev) return false;
      if (info.isDirectory()) {
        if (dir === np.mana && name === 'storage.lock') {
          if ((await fs.readdir(file)).length) return false;
          continue;
        }
        if (!folders.has(file) || !await visit(file)) return false;
        if (file !== np.mana) dirs.push(file);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1) return false;
      const rawRelative = path.relative(root, file);
      const relative = rawRelative.split(path.sep).join('/');
      if (dir === path.join(np.mana, 'transactions')) {
        const tx = await readOptionalObject(root, file);
        if (!tx?.id || tx.root !== storage.canonicalRoot(root) || name !== storage.hash(tx.id) + '.json' || tx.state !== 'committed') return false;
      } else if (isReview(rawRelative) || relative === '.mana/analysis-summary.json') {
        const record = await readOptionalObject(root, file);
        if (!record) return false;
        if (isReview(rawRelative) && (name !== record.id + '.json' || !/^review-[a-f0-9-]+$/u.test(record.id)
          || (record.receipt && (record.state !== 'committed' || record.receipt.planId !== record.id)) || typeof record.root !== 'string'
          || storage.canonicalRoot(record.root) !== storage.canonicalRoot(root))) return false;
        for (const item of record.receipt?.resources || []) {
          if (item.changed) receipts.add(item.path + ':' + item.afterHash);
        }
      } else if (!fixed.has(file)
        && dir !== np.chapters
        && !/^\.mana\/(?:analysis-(?:commit|progress|results)\.json|analysis-source\.txt|analysis-sources\/[a-f0-9]{64}\.txt)$/u.test(relative)) {
        // Cards and other reviewed outputs have no fixed names. A receipt
        // covers only the exact bytes it wrote, never a later manual edit.
        if (![np.worldMeta, np.outlineMaster, np.outlineMain, np.timelineEvents].includes(file)
          && !([np.characters, np.factions].includes(dir) && name.endsWith('.json'))) return false;
        generated.push(relative + ':' + contentHashExact(await readProjectText(root, file)));
      }
      files.set(file, cleanupIdentity(info));
    }
    return true;
  }
  if (!await visit(root) || !files.has(np.novelMeta) || generated.some(key => !receipts.has(key))) return null;
  return { root, dev: stat.dev, ino: stat.ino, owner: imported.runId, files, dirs };
}

async function cleanupOne(entry, cancelImport) {
  const matches = registry => {
    const rows = registry.projects.filter(row => typeof row?.id === 'string' && row.id.toLowerCase() === entry.id);
    return rows.length === 1 && isDeepStrictEqual(rows[0], entry) && expired(entry);
  };
  const before = await storage.exclusive(paths().root, async () => {
    if (!matches(await _readRegistry())) return null;
    try { return await cleanupSnapshot(entry); }
    catch (error) {
      if (error instanceof SyntaxError || ['invalid_resource_name', 'invalid_utf8', 'recovery_required'].includes(error.code)) return null;
      throw error;
    }
  });
  if (!before) return false;
  if (before.owner) {
    const run = await new (require('./importRunStore').ImportRunStore)().findByImportId(entry.id);
    if (run?.runId !== before.owner) return false;
  }
  // Cancellation may itself recover a commit and update the staging status.
  // Never wait for that authority while holding the registry or project lease.
  const run = await cancelImport(entry.id);
  if (run.importId !== entry.id || (before.owner && before.owner !== run.runId) || !['cancelled', 'completed'].includes(run.state)) return false;

  return storage.exclusive(paths().root, async () => {
    const registry = await _readRegistry();
    if (!matches(registry)) return false;
    const stat = await assertContainedFile(paths().root, before.root);
    if (stat?.dev !== before.dev || stat.ino !== before.ino) return false;
    const removed = await storage.exclusive(before.root, async () => {
      if (!isDeepStrictEqual(before, await cleanupSnapshot(entry))) return false;
      async function remove(file) {
        const stat = await assertProjectFile(paths().root, file);
        if (!stat || !isDeepStrictEqual(cleanupIdentity(stat), before.files.get(file))) throw new Error('staging file changed during cleanup');
        await fs.unlink(file);
      }
      const meta = path.join(before.root, 'novel.json');
      for (const file of before.files.keys()) if (file !== meta) await remove(file);
      for (const dir of before.dirs) await fs.rmdir(dir);
      await remove(meta);
      return true;
    });
    if (!removed) return false;
    await fs.rmdir(path.join(before.root, '.mana'));
    await fs.rmdir(before.root);
    registry.projects = registry.projects.filter(row => row?.id !== entry.id);
    await _writeRegistry(registry);
    return true;
  });
}

async function cleanupExpiredProjects(cancelImport) {
  const registry = await storage.exclusive(paths().root, _readRegistry);
  let deleted = 0, failure;
  for (const entry of registry.projects.filter(expired)) {
    try { if (await cleanupOne(entry, cancelImport)) deleted++; }
    catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
  return { deleted };
}

const reviewFolder = path.join('.mana', 'reviews');
const isReview = relative => path.dirname(relative) === reviewFolder && relative.endsWith('.json');

function promotedReview(relative, review, operation) {
  if (!/^review-[a-f0-9-]+$/u.test(review.id) || path.basename(relative) !== review.id + '.json'
      || review.root !== path.resolve(projectDir(operation.importId))) throw new Error('review target mismatch');
  if (review.state === 'review') throw Object.assign(new Error('请完成候选事实审阅后再创建项目'), { code: 'unresolved_facts' });
  if (!['cancelled', 'committed', 'superseded'].includes(review.state)) throw new Error('invalid promotion review state');
  return { ...review, sourceRoot: review.root, root: operation.targetDir };
}

function promotedMetadata(meta, result, now) {
  const { importMeta, ...novel } = meta;
  if (!importMeta || typeof importMeta !== 'object' || Array.isArray(importMeta)) throw new Error('staging metadata is missing');
  if (importMeta.sourceType === 'chatbox-html') {
    const { sourceType, sourceFiles, importedAt, messageCount, sessionTitles, extractedAt, notes, selectionAudit, selectionAudits } = importMeta;
    novel.importMeta = {
      sourceType, sourceFiles: sourceFiles || [], importedAt: importedAt || now, messageCount: messageCount || 0,
      sessionTitles: sessionTitles || [], extractedAt: extractedAt || '', notes: notes || '',
      ...(selectionAudit ? { selectionAudit } : {}), ...(selectionAudits ? { selectionAudits } : {}),
    };
  }
  return { ...novel, id: result.id, title: result.title, updatedAt: now };
}

function projectMarker(result, now) {
  return { type: 'novel', version: 1, id: result.id, title: result.title, createdAt: now };
}

// Before a manifest exists cancellation may remove only the exact host projection.
function isPreparedCopy(relative, source, target, operation, sourceNovel) {
  try {
    let expected;
    if (isReview(relative)) {
      if (!source || !isUtf8(source)) return false;
      expected = promotedReview(relative, JSON.parse(source), operation);
    } else {
      if (relative !== 'novel.json' && relative !== '.mana-project') return false;
      const meta = JSON.parse(sourceNovel);
      const result = { ...operation.result, title: operation.result.title || meta.title || '导入的小说' };
      const actual = JSON.parse(target);
      const now = relative === 'novel.json' ? actual.updatedAt : actual.createdAt;
      if (new Date(now).toISOString() !== now) return false;
      expected = relative === 'novel.json' ? promotedMetadata(meta, result, now) : projectMarker(result, now);
    }
    return target.equals(Buffer.from(JSON.stringify(expected, null, 2)));
  } catch { return false; }
}

// Only app-owned documents have a text/JSON contract. Attachments are opaque.
function validatePromotionDocument(relative, bytes, cardFiles, ids) {
  const key = relative.split(path.sep).join('/');
  if (key === 'timeline/events.jsonl') {
    parseJsonl(bytes, { validateUtf8: true, onError(error) { throw Object.assign(new Error(error.message), error); } });
    return;
  }
  const card = cardFiles.has(relative);
  const document = card || ['world/meta.json', 'world/places.json', 'outlines/nodes.json', 'sources/import-source.json', '.mana/analysis-summary.json'].includes(key)
    || /^factions\/[^/]+\.json$/u.test(key);
  if (!document && !/^(?:(?:chapters|summaries|outlines)\/.+\.md|style\/memory\.md|world\/lore\.md|sources\/analysis-hints\.md|\.mana\/analysis-sources\/[^/]+\.txt)$/u.test(key)) return;
  if (!isUtf8(bytes)) throw Object.assign(new Error('Invalid UTF-8: ' + relative), { code: 'invalid_utf8' });
  if (card) parseStagingCard(bytes.toString(), relative, ids);
  else if (key === 'world/places.json') parsePlacesDocument(bytes.toString());
  else if (key === 'outlines/nodes.json') validateOutlineNodes(JSON.parse(bytes));
  else if (document) parseObject(bytes.toString(), relative);
}

async function preparePromotion(importId, operation, abortSignal) {
  const assertNotAborted = () => { if (abortSignal?.aborted) throw abortSignal.reason || new DOMException('aborted', 'AbortError'); };
  assertNotAborted();
  const sourceDir = await checkedProjectDir(importId);
  const { targetDir, tempDir, result } = operation;
  const canonical = storage.canonicalRoot;
  const source = canonical(sourceDir), target = canonical(targetDir);
  if (source === target || target.startsWith(source + path.sep) || source.startsWith(target + path.sep)) throw Object.assign(new Error('正式目标目录不能与暂存来源重叠'), { code: 'invalid_import_target', retryable: true });
  await fs.mkdir(path.dirname(targetDir), { recursive: true });
  await fs.mkdir(tempDir);
  storage.registerRoot(tempDir);
  const expected = new Map();
  async function generated(relative, content) {
    const file = path.join(tempDir, relative);
    await assertProjectFile(tempDir, file);
    await storage.writeFile(file, content);
    expected.set(relative, contentHashExact(content));
  }
  await generated(path.join('.mana', 'promotion-owner.json'), JSON.stringify(require('./promotionTransactions').owner(operation)));

  async function copyDir(src, dst) {
    assertNotAborted();
    for (const entry of await fs.readdir(src, { withFileTypes: true })) {
      assertNotAborted();
      if (src === path.join(sourceDir, '.mana') && ['transactions', 'storage.lock', 'character-reviews', 'analysis-commit.json', 'promotion-owner.json', 'import-manifest.json'].includes(entry.name)) continue;
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      const relative = path.relative(sourceDir, srcPath);
      if (entry.isDirectory()) {
        await assertContainedFile(sourceDir, srcPath);
        await assertContainedFile(tempDir, dstPath);
        await fs.mkdir(dstPath, { recursive: true });
        await copyDir(srcPath, dstPath);
      } else {
        await assertProjectFile(sourceDir, srcPath);
        if (await assertContainedFile(tempDir, dstPath) || relative === '.mana-project') throw new Error('unexpected promotion file: ' + relative);
        if (isReview(relative)) {
          const review = JSON.parse(await readProjectText(sourceDir, srcPath));
          await generated(relative, JSON.stringify(promotedReview(relative, review, operation), null, 2));
        } else {
          await fs.copyFile(srcPath, dstPath, fs.constants.COPYFILE_EXCL);
          expected.set(relative, null);
        }
      }
    }
  }
  await copyDir(sourceDir, tempDir);
  assertNotAborted();
  // Bind the title, provenance and identity to the same bytes that were copied.
  const meta = await readNovelMetadata(tempDir, { expectedId: importId, missingCode: 'staging_missing' });
  result.title ||= meta.title || '导入的小说';
  const now = new Date().toISOString();
  await generated('novel.json', JSON.stringify(promotedMetadata(meta, result, now), null, 2));
  await generated('.mana-project', JSON.stringify(projectMarker(result, now), null, 2));
  const cardFiles = new Set((await listCharacterFiles(tempDir)).map(file => path.join('characters', file)));
  const cardIds = new Set();
  const manifest = [];
  async function scan(dirPath) {
    for (const entry of (await fs.readdir(dirPath, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      assertNotAborted();
      const file = path.join(dirPath, entry.name);
      const relative = path.relative(tempDir, file);
      if (relative === path.join('.mana', 'transactions') || relative === path.join('.mana', 'storage.lock')) continue;
      if (entry.isDirectory()) {
        await assertContainedFile(tempDir, file);
        await scan(file);
      } else {
        if (!expected.has(relative)) throw new Error('unexpected promotion file: ' + relative);
        await assertProjectFile(tempDir, file);
        const data = await fs.readFile(file);
        validatePromotionDocument(relative, data, cardFiles, cardIds);
        const hash = contentHashExact(data);
        if (expected.get(relative) && expected.get(relative) !== hash) throw new Error('promotion file changed: ' + relative);
        expected.delete(relative);
        manifest.push({ path: relative, bytes: data.length, hash });
      }
    }
  }
  await scan(tempDir);
  assertNotAborted();
  if (expected.size) throw new Error('promotion manifest is incomplete');
  const manifestPath = path.join(tempDir, '.mana', 'import-manifest.json');
  if (await assertContainedFile(tempDir, manifestPath)) throw new Error('unexpected promotion manifest');
  await storage.writeFile(manifestPath, JSON.stringify({ schemaVersion: 2, operationId: operation.operationId, resources: manifest }, null, 2));
  assertNotAborted();
  // All generated writes have committed. Do not delete an unexpected journal.
  const transactions = path.join(tempDir, '.mana', 'transactions');
  if (await assertContainedFile(tempDir, transactions)) await fs.rmdir(transactions);
  return manifest;
}

const completePromotion = (importId) => storage.exclusive(paths().root, () =>
  updateStagingStatus(importId, 'promoted'));
async function executePromotion(importId, options, authority) {
  const sourceDir = await checkedProjectDir(importId);
  return require('./promotionTransactions').commit(importId, options,
    (id, operation, signal) => storage.transaction(sourceDir, () => preparePromotion(id, operation, signal)),
    completePromotion, { ...authority, sourceDir, isPreparedCopy });
}
async function cleanupPromotion(importId) {
  const store = new (require('./importRunStore').ImportRunStore)();
  return require('./promotionTransactions').cleanup(importId, { sourceDir: await checkedProjectDir(importId), isPreparedCopy, read: () => store.findByImportId(importId) });
}
const recordCancelRequest = (id) => require('./promotionTransactions').requestCancel(id);

module.exports = {
  createStagingProject, getStagingProject, listStagingProjects, checkDuplicateImport, findDuplicateSource,
  markDiscarded: id => storage.exclusive(paths().root, () => updateStagingStatus(id, 'discarded')),
  updateStagingStatus, cleanupExpiredProjects,
  executePromotion, cleanupPromotion, recordCancelRequest,
  getPromotion: require('./promotionTransactions').get,
};

for (const name of ['createStagingProject', 'updateStagingStatus']) {
  const operation = module.exports[name];
  module.exports[name] = (...args) => storage.exclusive(paths().root, () => operation(...args));
}
