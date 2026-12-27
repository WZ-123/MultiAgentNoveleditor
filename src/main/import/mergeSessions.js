'use strict';

const path = require('node:path');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { paths } = require('../store/paths');
const { assertEntityId, assignEntityIds, characterFileName, listCharacterFiles, readProjectText, readOptionalProjectText, assertContainedFile } = require('../store/entityIdentity');
const { snapshot, commitPlan, conflict, digest } = require('./resourcePlan');
const storage = require('../store/projectTransactions');
const data = require('../store/novelData');
const { mergeCharacterContent, preserveScanData } = require('../../domain/mergeCharacter.mjs');
const { identityError } = require('../store/resourceIdentity');

function sessionFile(id) {
  if (!/^merge-[a-f0-9-]+$/u.test(id)) throw new Error('invalid merge session id');
  return path.join(paths().root, 'import-merge-sessions', `${id}.json`);
}
function materialRoot() { return path.join(paths().root, 'import-merge-sessions'); }
async function save(session) {
  session.updatedAt = new Date().toISOString();
  await storage.transaction(materialRoot(), () => require('../store/jsonStore').writeJson(sessionFile(session.id), session));
}

async function getMergeSession(id) {
  const text = await readOptionalProjectText(paths().root, sessionFile(id));
  if (text === null) return null;
  const session = JSON.parse(text);
  if (session?.id !== id || !Array.isArray(session.items) || !session.novelId || !session.stagingId) throw Object.assign(new Error('合并材料身份损坏'), { code: 'recovery_required', retryable: true });
  return session;
}

// V2 sessions may expose different choices on every item. Keep their exact
// scope. New materials store each offered source once, independent of choices.
function sessionView(session, { sharedCharacters = false } = {}) {
  if (!session || session.schemaVersion !== 3) return session;
  const { characterSources, ...view } = session;
  const candidates = characterSources.map(({ id, name, baseline }) => ({
    id, name, relative: baseline.relative, card: JSON.parse(baseline.before),
  }));
  const baselines = !sharedCharacters && Object.fromEntries(characterSources.map(({ baseline }) => [baseline.relative, baseline]));
  view.items = session.items.map(item => {
    if (item.type !== 'character') return item;
    const { independentBaseline, ...entry } = item;
    if (sharedCharacters) return entry;
    // Legacy callers can edit their own copies without affecting other items.
    // Keep unopened items linear, including when only a single decision is read.
    let choices, snapshots;
    return {
      ...entry,
      get identityCandidates() { return choices ??= structuredClone(candidates); },
      set identityCandidates(value) { choices = value; },
      get identityBaselines() { return snapshots ??= structuredClone({ ...baselines, [independentBaseline.relative]: independentBaseline }); },
      set identityBaselines(value) { snapshots = value; },
    };
  });
  if (sharedCharacters) view.identityCandidates = candidates;
  else view.schemaVersion = 2;
  return view;
}

async function mustGet(id) {
  const session = await getMergeSession(id);
  if (!session) throw new Error(`Merge session not found: ${id}`);
  return session;
}
function editable(session) {
  if (session.plan || session.receipt) throw new Error('merge commit has started; resume finalization before changing decisions');
}
async function list(root, directory, extension) {
  if (!await assertContainedFile(root, directory)) return [];
  try { return (await fsp.readdir(directory)).filter((name) => name.endsWith(extension)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function listResources(root, directory, extension, prefix = '') {
  if (!await assertContainedFile(root, directory)) return [];
  let entries;
  try { entries = await fsp.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const resources = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw identityError('symlink resource is not allowed');
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) resources.push(...await listResources(root, file, extension, relative));
    else if (entry.isFile() && entry.name.endsWith(extension)) resources.push(relative);
  }
  return resources;
}
function chapterDependencies(scan) {
  if (!Array.isArray(scan?.sources) || !scan.sources.length) throw Object.assign(new Error('章节扫描缺少原始来源版本，请重新扫描'), { code: 'stale_import_review' });
  return scan.sources.map(source => {
    const name = require('../store/resourceIdentity').assertChapterName(source.name);
    if (!/^[a-f0-9]{64}$/u.test(source.hash)) throw Object.assign(new Error('章节扫描来源版本无效，请重新扫描'), { code: 'stale_import_review' });
    return { relative: `chapters/${name}`, beforeHash: source.hash };
  });
}
async function checkSourceDependencies(root, dependencies) {
  for (const dependency of dependencies || []) {
    if ((await snapshot(root, dependency.relative)).beforeHash !== dependency.beforeHash) throw Object.assign(new Error(`扫描后来源章节已变化，请重新扫描：${dependency.relative}`), { code: 'stale_import_review', retryable: true });
  }
}
async function stagingMetadata(stagingDir, expectedId) {
  await assertContainedFile(path.dirname(stagingDir), stagingDir);
  return require('../store/novels').readNovelMetadata(stagingDir, { expectedId });
}

async function scanDependencies(session) {
  if (session.sourceDependencies) return session.sourceDependencies;
  if (!session.chapterScan) return [];
  const meta = await stagingMetadata(session.stagingDir, session.stagingId);
  return chapterDependencies(meta.importMeta?.existingChapterScan);
}

async function buildMergeSession(stagingDir, novelId, novelDir, boundId) {
  assertEntityId(novelId);
  const stagingMeta = await stagingMetadata(stagingDir, path.basename(stagingDir));
  const chapterScan = stagingMeta.importMeta?.existingChapterScan;
  if (chapterScan && chapterScan.novelId !== novelId) throw new Error('章节扫描只能补充原目标小说');
  if (chapterScan?.sourceNovelDir && storage.canonicalRoot(chapterScan.sourceNovelDir) !== storage.canonicalRoot(novelDir)) throw Object.assign(new Error('章节扫描后原目标目录已变化，请重新扫描'), { code: 'stale_import_review' });
  const sourceDependencies = chapterScan ? chapterDependencies(chapterScan) : [];
  await checkSourceDependencies(novelDir, sourceDependencies);
  // Reopening an unfinished import restores its decisions, including a partial commit.
  const existing = await storage.exclusive(materialRoot(), async () => {
    const ids = boundId ? [boundId] : (await list(paths().root, materialRoot(), '.json')).map(file => path.basename(file, '.json'));
    for (const id of ids) {
      const session = await mustGet(id);
      if (session.stagingId === path.basename(stagingDir) && session.stagingDir === path.resolve(stagingDir) && session.novelId === novelId && session.novelDir === path.resolve(novelDir)) return session;
    }
    if (boundId) throw Object.assign(new Error('合并会话与暂存项目或目标不一致'), { code: 'import_target_mismatch' });
    return null;
  });
  if (existing) return { session: existing, created: false };

  const items = [];
  const sourceSnapshots = [];
  for (const file of await list(stagingDir, path.join(stagingDir, '.mana', 'analysis-sources'), '.txt')) {
    const relative = `.mana/analysis-sources/${file}`;
    const content = await readProjectText(stagingDir, path.join(stagingDir, relative));
    if (`${crypto.createHash('sha256').update(content).digest('hex')}.txt` !== file) throw new Error('分析来源快照身份损坏');
    const baseline = await snapshot(novelDir, relative);
    if (baseline.before !== null && baseline.before !== content) throw new Error('已有分析来源快照内容冲突');
    sourceSnapshots.push({ ...baseline, after: content });
  }
  for (const file of await list(stagingDir, path.join(stagingDir, '.mana', 'reviews'), '.json')) {
    const relative = `.mana/reviews/${file}`;
    const review = JSON.parse(await readProjectText(stagingDir, path.join(stagingDir, relative)));
    if (review.state === 'review') throw Object.assign(new Error('请完成候选事实审阅后再合并'), { code: 'unresolved_facts' });
    const content = JSON.stringify({ ...review, sourceRoot: review.sourceRoot || review.root, root: path.resolve(novelDir) }, null, 2);
    const baseline = await snapshot(novelDir, relative);
    if (baseline.before !== null && baseline.before !== content) throw new Error('已有事实审阅来源身份冲突');
    sourceSnapshots.push({ ...baseline, after: content });
  }
  const targetKeys = new Set();
  let characterNames;
  async function add(relative, content, type, label, options = {}, captured) {
    const key = relative.normalize('NFKC').toLowerCase();
    if (targetKeys.has(key)) throw new Error(`import resources collide at ${relative}`);
    targetKeys.add(key);
    const directory = path.dirname(path.join(novelDir, relative));
    const names = type === 'character' ? (characterNames ??= await list(novelDir, directory, '')) : await list(novelDir, directory, '');
    const file = path.basename(relative);
    const wanted = file.normalize('NFKC').toLowerCase();
    for (const name of names) {
      if (name !== file && name.normalize('NFKC').toLowerCase() === wanted) throw identityError(`cross-platform import collision: ${relative}`, 'resource_name_conflict');
    }
    const baseline = captured || await snapshot(novelDir, relative);
    const existing = baseline.before;
    if (type === 'character' && !captured && existing !== null) throw identityError('角色文件名已被占用：' + relative, 'resource_name_conflict');
    items.push({ id: options.id || `resource-${items.length}`, type, label: label || relative, relative,
      severity: existing !== null ? 'normal' : 'minor', leftContent: content, rightContent: existing || '',
      leftSource: 'imported', rightSource: 'existing', resolution: null, resolvedContent: null,
      userNote: '', status: 'pending', ...baseline, ...options });
  }
  // IDs bind resources. Labels only suggest targets for an explicit review decision.
  const imported = [];
  for (const file of (await listCharacterFiles(stagingDir)).sort()) {
    imported.push(JSON.parse(await readProjectText(stagingDir, path.join(stagingDir, 'characters', file))));
  }
  const sources = imported.length ? await data.listCharacterSources(novelDir) : new Map();
  const characterSources = Array.from(sources, ([id, { character, baseline }]) => ({ id, name: character.name, baseline }));
  characterSources.sort((a, b) => a.baseline.relative < b.baseline.relative ? -1 : 1);
  for (const card of assignEntityIds(imported, 'character')) {
    const old = sources.get(card.id)?.baseline;
    const relative = old?.relative || 'characters/' + characterFileName(card.id);
    const content = mergeCharacterContent(card, card.id, old && JSON.parse(old.before), chapterScan);
    await add(relative, content, 'character', card.name, { characterId: card.id, importedCard: card, identityTarget: old ? card.id : null,
      independentCharacterId: old ? `${card.id}-import-${crypto.randomUUID()}` : card.id,
      defaultRelative: relative, defaultCharacterId: card.id }, old);
  }
  // Every persisted import resource is reviewed. Place objects are reviewed as a
  // complete JSON collection so IDs, extra fields and additions survive decisions.
  const domains = [['world', '.md'], ['world', '.json'], ['chapters', '.md'], ['factions', '.json'],
    ['timeline', '.jsonl'], ['outlines', '.md'], ['outlines', '.json'], ['style', '.md'], ['assets', '.json'], ['summaries', '.md']];
  const sourceMaster = path.relative(stagingDir, await data.resolveOutlineMasterPath(stagingDir)).replaceAll(path.sep, '/');
  const targetMaster = path.relative(novelDir, await data.resolveOutlineMasterPath(novelDir)).replaceAll(path.sep, '/');
  for (const [domain, extension] of domains) {
    // These chapters are immutable analysis sources, never proposed body edits.
    if (chapterScan && domain === 'chapters') continue;
    for (const file of await listResources(stagingDir, path.join(stagingDir, domain), extension)) {
      const master = domain === 'outlines' && ['main.md', 'outline.md'].includes(file);
      if (master && `${domain}/${file}` !== sourceMaster) continue;
      let content = await readProjectText(stagingDir, path.join(stagingDir, domain, file));
      if (!content.trim()) continue;
      const relative = master ? targetMaster : `${domain}/${file}`;
      const baseline = chapterScan && relative === 'world/meta.json' ? await snapshot(novelDir, relative) : null;
      if (baseline?.before != null) content = JSON.stringify(preserveScanData(JSON.parse(baseline.before), JSON.parse(content)), null, 2);
      // Empty staging placeholders do not authorize clearing existing data.
      if (relative === 'world/places.json' && !(JSON.parse(content).places || []).length) continue;
      await add(relative, content, domain === 'chapters' ? 'chapter' : domain === 'outlines' ? 'outline' : domain.replace(/s$/u, ''), relative,
        relative === 'world/lore.md' ? { id: 'world-lore' } : master ? { outlineMaster: true } : {}, baseline);
    }
  }
  for (const item of items.filter((entry) => entry.type === 'character')) {
    const independentRelative = 'characters/' + characterFileName(item.independentCharacterId);
    item.independentBaseline = independentRelative === item.relative
      ? { relative: independentRelative, before: item.before, beforeHash: item.beforeHash }
      : await snapshot(novelDir, independentRelative);
  }
  const session = { id: `merge-${crypto.randomUUID()}`, schemaVersion: 3, characterSources, chapterScan: !!chapterScan, sourceDependencies, sourceSnapshots, stagingDir: path.resolve(stagingDir), stagingId: path.basename(stagingDir),
    novelId, novelDir: path.resolve(novelDir), items, createdAt: new Date().toISOString() };
  return { session, created: true };
}
// Match only an original offer. Never rebase a choice onto current file bytes.
function reviewedCharacterTarget(session, item, id) {
  const shared = session.schemaVersion === 3;
  const offered = shared ? session.characterSources : item.identityCandidates || [];
  const matches = id === null ? [] : offered.filter(c => c.id === id);
  if (matches.length > 1) throw new Error('ambiguous identity target');
  const target = matches[0];
  if (id !== null && !target) throw new Error('identity target was not offered for review');
  const relative = id === null ? 'characters/' + characterFileName(item.independentCharacterId)
    : shared ? target.baseline.relative : target.relative;
  let baseline;
  if (shared) baseline = target ? target.baseline : item.independentBaseline;
  else if (item.identityBaselines) baseline = item.identityBaselines[relative];
  else if (item.relative === relative) baseline = item;
  if (!baseline || (baseline.relative && baseline.relative !== relative) || digest(baseline.before) !== baseline.beforeHash) throw new Error('identity target lacks reviewed baseline');
  if (!target && baseline.before !== null) throw identityError('独立角色文件已被占用：' + relative, 'resource_name_conflict');
  const original = baseline.before === null ? null : JSON.parse(baseline.before);
  if (target && (data.normalizeCharacter(original, { stored: true })?.id !== id || (!shared && !isDeepStrictEqual(original, target.card)))) {
    throw new Error('identity target does not match reviewed baseline');
  }
  return { target, relative, baseline, original };
}

async function resolveConflict(id, itemId, decision, { resolvedContent, userNote, matchCharacterId } = {}) {
  const session = await mustGet(id); editable(session);
  const item = session.items.find((item) => item.id === itemId);
  if (!item) throw new Error('merge item not found');
  if (!['left', 'right', 'edited', 'ai_merged', 'disputed'].includes(decision)) throw new Error('invalid merge decision');
  if (['edited', 'ai_merged'].includes(decision) && typeof resolvedContent !== 'string') throw new Error('resolved content required');
  if (item.type === 'character' && matchCharacterId !== undefined) {
    const { target, relative, baseline, original } = reviewedCharacterTarget(session, item, matchCharacterId);
    if (session.items.some((other) => other.id !== item.id && other.relative.normalize('NFKC').toLowerCase() === relative.normalize('NFKC').toLowerCase())) throw new Error('multiple imported characters map to one reviewed target');
    Object.assign(item, { before: baseline.before, beforeHash: baseline.beforeHash, relative, characterId: target?.id || item.independentCharacterId, identityTarget: target?.id || null });
    item.leftContent = mergeCharacterContent(item.importedCard, item.characterId, original, session.chapterScan);
    item.rightContent = item.before || '';
    if (resolvedContent) {
      const edited = JSON.parse(resolvedContent); edited.id = item.characterId; resolvedContent = JSON.stringify(edited, null, 2);
    }
  }
  item.resolution = decision;
  item.resolvedContent = decision === 'left' ? item.leftContent : decision === 'right' ? item.rightContent : resolvedContent;
  item.status = decision === 'disputed' ? 'disputed' : 'resolved';
  if (userNote !== undefined) item.userNote = String(userNote);
  await save(session); return item;
}
async function resetItem(id, itemId) {
  const session = await mustGet(id); editable(session);
  if (itemId !== undefined && (typeof itemId !== 'string' || !itemId || !session.items.some((item) => item.id === itemId))) {
    throw Object.assign(new Error('invalid merge item identity'), { code: 'invalid_merge_item' });
  }
  for (const item of session.items.filter((item) => itemId === undefined || item.id === itemId)) {
    Object.assign(item, { resolution: null, resolvedContent: null, userNote: '', status: 'pending' });
  }
  await save(session);
}
function resetAll(id) { return resetItem(id); }
function summaryFor(session) {
  return { total: session.items.length, resolved: session.items.filter((i) => i.status === 'resolved').length,
    disputed: session.items.filter((i) => i.status === 'disputed').length, pending: session.items.filter((i) => i.status === 'pending').length };
}
async function getMergeSummary(id) { const s = await getMergeSession(id); return s ? summaryFor(s) : null; }
function unresolved(item) {
  return Object.assign(new Error('合并取舍不完整或与审阅内容不符，请核对：' + item.relative), { code: 'unresolved_conflicts', retryable: true });
}

function checkBaseline(item) {
  if ((item.before !== null && typeof item.before !== 'string') || digest(item.before) !== item.beforeHash) throw unresolved(item);
}

// Only keeping an absent original can produce null. An explicitly empty edit
// is a text file, never an instruction to delete an existing resource.
function reviewedContent(item) {
  checkBaseline(item);
  const { resolution, resolvedContent, before } = item;
  if (item.status !== 'resolved') throw unresolved(item);
  if (resolution === 'right') {
    if (resolvedContent !== item.rightContent && !(before === null && resolvedContent === null)) throw unresolved(item);
    return before;
  }
  if (typeof resolvedContent !== 'string') throw unresolved(item);
  if (resolution === 'left') {
    if (resolvedContent !== item.leftContent) throw unresolved(item);
  } else if (!['edited', 'ai_merged'].includes(resolution)) throw unresolved(item);
  if (item.type === 'character' && Object.hasOwn(item, 'identityTarget') && (item.identityTarget ?? item.independentCharacterId) !== item.characterId) throw unresolved(item);
  return resolvedContent;
}

async function commitMerge(id, authority) {
  const session = await storage.exclusive(materialRoot(), () => mustGet(id));
  const run = await authority.read();
  if (session.novelId !== authority.target.id || session.stagingId !== authority.target.importId || storage.canonicalRoot(session.novelDir) !== authority.target.root) throw Object.assign(new Error('合并材料目标与运行身份不一致'), { code: 'recovery_required', retryable: true });
  session.novelDir = authority.target.root;
  await require('../store/novels').readNovelMetadata(session.novelDir, { expectedId: authority.target.id });
  let plan;
  if (run.commitDecision) {
    if (run.commitDecision.id !== id || !run.commitDecision.plan) throw Object.assign(new Error('合并决定缺少已绑定的文件计划'), { code: 'recovery_required', retryable: true });
    plan = structuredClone(run.commitDecision.plan);
  } else {
    if (!session.items.length) throw Object.assign(new Error('import has no resources to merge'), { code: 'empty_merge_plan' });
    const changes = [];
    for (const item of session.items) {
      const after = reviewedContent(item);
      if (after !== null && item.relative.endsWith('.json')) {
        const object = JSON.parse(after);
        if (item.type === 'character' && after !== item.before && object?.id !== item.characterId) throw unresolved(item);
        if (item.relative === 'world/places.json' && !Array.isArray(object.places)) throw new Error('places must be an array');
      }
      if (after !== null && item.relative.endsWith('.jsonl')) for (const line of after.split('\n').filter(Boolean)) JSON.parse(line);
      changes.push({ relative: item.relative, before: item.before, beforeHash: item.beforeHash, after });
    }
    if (session.items.some(item => item.resolution !== 'right')) {
      for (const source of session.sourceSnapshots || []) {
        checkBaseline(source);
        if (typeof source.after !== 'string') throw unresolved(source);
        changes.push(source);
      }
    }
    // Read-only source dependencies travel with the durable decision, never as
    // no-op writes to the author's chapters.
    plan = { id, changes, sourceDependencies: await scanDependencies(session), state: 'prepared' };
  }
  session.plan = plan;
  try {
    const published = await storage.committedReceipt(session.novelDir, plan);
    if (!published) {
      await checkSourceDependencies(session.novelDir, plan.sourceDependencies || await scanDependencies(session));
    }
    if (!run.commitDecision && !published) {
      // Older pending sessions may have captured another card by basename, or
      // missed a legacy card with the same normalized ID under a different name.
      const characters = session.items.filter(item => item.type === 'character' && item.resolution !== 'right');
      const verified = new Set();
      if (characters.length) {
        const current = await data.listCharacterSources(session.novelDir);
        for (const item of characters) {
          const owner = current.get(item.characterId)?.baseline;
          const matches = item.before === null
            ? !owner
            : owner?.relative === item.relative && owner.beforeHash === item.beforeHash;
          if (!matches) {
            throw Object.assign(conflict(item.relative), { relative: item.relative });
          }
          if (owner) verified.add(item.relative);
        }
      }
      // A stale character binding follows the existing re-review path first.
      // Otherwise a mismatched display must not authorize replacing unseen text.
      for (const item of session.items) {
        if (item.rightContent !== (item.before ?? '')) throw unresolved(item);
      }
      for (const item of session.items.filter(item => item.outlineMaster)) {
        const relative = path.relative(session.novelDir, await data.resolveOutlineMasterPath(session.novelDir)).replaceAll(path.sep, '/');
        if (relative !== item.relative) throw Object.assign(new Error('审阅后总纲存储入口已变化，请重新审阅'), { code: 'stale_import_review', retryable: true });
      }
      for (const item of plan.changes) {
        if (!verified.has(item.relative) && (await snapshot(session.novelDir, item.relative)).beforeHash !== item.beforeHash) throw conflict(item.relative);
      }
    }
    await authority.decide({ id, kind: 'merge', sessionId: id, novelId: authority.target.id, importId: authority.target.importId, targetDir: authority.target.root, plan });
    await save(session);
    const receipt = await commitPlan(session.novelDir, plan, () => save(session));
    await data.rebuildCharacterIndex(session.novelDir);
    session.receipt = { ...receipt, novelId: session.novelId, stagingId: session.stagingId, targetDir: session.novelDir }; await save(session);
    return session.receipt;
  } catch (error) {
    if (error.code === 'stale_import_review' && !run.commitDecision) {
      delete session.plan;
      for (const item of session.items) {
        const relative = item.outlineMaster ? path.relative(session.novelDir, await data.resolveOutlineMasterPath(session.novelDir)).replaceAll(path.sep, '/') : item.relative;
        const current = await snapshot(session.novelDir, relative);
        if (error.relative === relative || relative !== item.relative || current.beforeHash !== item.beforeHash) Object.assign(item, current, { label: item.outlineMaster ? relative : item.label, rightContent: current.before || '', resolution: null, resolvedContent: null, status: 'pending' });
      }
      await authority.stale(session, error);
    }
    throw error;
  }
}

async function prepareSession(stagingDir, novelId, novelDir, options) {
  const lock = path.join(paths().root, 'import-merge-executions', 'prepare-' + storage.hash(`${path.resolve(stagingDir)}:${novelId}`));
  return storage.exclusive(lock, async () => {
    const { session, created } = await storage.transaction(stagingDir, () => storage.transaction(novelDir, () => buildMergeSession(stagingDir, novelId, novelDir, options?.boundId)));
    if (created) await save(session);
    const { items, identityCandidates } = sessionView(session, options);
    const result = { sessionId: session.id, items, summary: summaryFor(session) };
    if (options?.sharedCharacters) result.chapterScan = !!session.chapterScan;
    if (identityCandidates) result.identityCandidates = identityCandidates;
    return result;
  });
}
async function executeMerge(id, authority) {
  const novels = require('../store/novels');
  return novels.withProjectIdentity(authority.target.id, async () => {
    const target = await novels.pathsFor(authority.target.id);
    const root = storage.canonicalRoot(target.root);
    if (authority.target.root && storage.canonicalRoot(authority.target.root) !== root) throw Object.assign(new Error('合并审阅后的项目登记目录已变化'), { code: 'recovery_required', retryable: true });
    authority = { ...authority, target: { ...authority.target, root } };
    return storage.exclusive(path.join(paths().root, 'import-merge-executions', id), async () => {
      const receipt = await storage.exclusive(root, () => commitMerge(id, authority));
      // No application/registry lease is acquired while holding the target.
      await require('./stagingStorage').updateStagingStatus(authority.target.importId, 'merged');
      return receipt;
    });
  });
}

async function legacyDecision(importId) {
  const candidates = await storage.exclusive(materialRoot(), async () => {
    const matches = [];
    for (const file of await list(paths().root, materialRoot(), '.json')) {
      const session = await mustGet(path.basename(file, '.json'));
      if (session.stagingId === importId && session.plan) matches.push(session);
    }
    return matches;
  });
  const decisions = [];
  for (const s of candidates) {
    const receipt = await storage.committedReceipt(s.novelDir, s.plan);
    if (receipt) decisions.push({ id: s.id, kind: 'merge', sessionId: s.id, novelId: s.novelId, importId, targetDir: storage.canonicalRoot(s.novelDir), plan: s.plan, receipt: { ...receipt, novelId: s.novelId, stagingId: importId, targetDir: storage.canonicalRoot(s.novelDir) } });
  }
  if (decisions.length > 1) throw Object.assign(new Error('旧导入有多个已提交合并，需核对运行身份'), { code: 'recovery_required', retryable: true });
  return decisions[0] || null;
}
module.exports = {
  getMergeSession: (id, options) => storage.exclusive(materialRoot(), async () => sessionView(await getMergeSession(id), options)),
  getMergeSummary: id => storage.exclusive(materialRoot(), () => getMergeSummary(id)),
  materialRoot,
  saveMaterial: save,
  prepareSession,
  executeMerge,
  legacyDecision,
  applyDecision: resolveConflict,
  resetChoices: resetItem,
};
