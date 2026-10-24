'use strict';

const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const { paths } = require('../store/paths');
const { assertEntityId, assignEntityIds, entityFileName, assertContainedFile } = require('../store/entityIdentity');
const { snapshot, read, commitPlan } = require('./resourcePlan');
const storage = require('../store/projectTransactions');

function sessionFile(id) {
  if (!/^merge-[a-f0-9-]+$/u.test(id)) throw new Error('invalid merge session id');
  return path.join(paths().root, 'import-merge-sessions', `${id}.json`);
}
function materialRoot() { return path.join(paths().root, 'import-merge-sessions'); }
async function save(session) {
  session.updatedAt = new Date().toISOString();
  await storage.transaction(materialRoot(), () => require('../store/jsonStore').writeJson(sessionFile(session.id), session));
}

function getMergeSession(id) {
  try {
    const session = JSON.parse(fs.readFileSync(sessionFile(id), 'utf8'));
    if (session.id !== id || !Array.isArray(session.items) || !session.novelId || !session.stagingId) throw Object.assign(new Error('合并材料身份损坏'), { code: 'recovery_required', retryable: true });
    return session;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function mustGet(id) {
  const session = getMergeSession(id);
  if (!session) throw new Error(`Merge session not found: ${id}`);
  return session;
}
function editable(session) {
  if (session.plan || session.receipt) throw new Error('merge commit has started; resume finalization before changing decisions');
}
async function list(directory, extension) {
  try { return (await fsp.readdir(directory)).filter((name) => name.endsWith(extension)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function listResources(root, directory, extension, prefix = '') {
  let entries;
  try { entries = await fsp.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const resources = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name);
    await assertContainedFile(root, file);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) resources.push(...await listResources(root, file, extension, relative));
    else if (entry.isFile() && entry.name.endsWith(extension)) resources.push(relative);
  }
  return resources;
}
function preserveScanData(old, card) {
  if (!old) return card;
  const candidate = { ...old, ...card, evidence: { ...old.evidence, ...card.evidence }, _analysisCandidates: { ...old._analysisCandidates, ...card._analysisCandidates },
    _importAuthorConstraints: [...new Set([...(old._importAuthorConstraints || []), ...(card._importAuthorConstraints || [])])],
    _factReviewHistory: [...new Set([...(old._factReviewHistory || []), old._factReviewId, ...(card._factReviewHistory || [])].filter(Boolean))] };
  for (const [field, entries] of Object.entries(old._analysisCandidates || {})) candidate._analysisCandidates[field] = [...entries, ...(card._analysisCandidates?.[field] || [])].filter((entry, index, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(entry)) === index);
  for (const [key, value] of Object.entries(old)) {
    if (!key.startsWith('_') && key !== 'evidence' && (card[key] == null || card[key] === '' || Array.isArray(card[key]) && !card[key].length) && !card._analysisCandidates?.[key]?.length) candidate[key] = value;
  }
  return candidate;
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
async function buildMergeSession(stagingDir, novelId, novelDir) {
  assertEntityId(novelId);
  const stagingMeta = JSON.parse(await fsp.readFile(path.join(stagingDir, 'novel.json'), 'utf8'));
  const chapterScan = stagingMeta.importMeta?.existingChapterScan;
  if (chapterScan && chapterScan.novelId !== novelId) throw new Error('章节扫描只能补充原目标小说');
  if (chapterScan?.sourceNovelDir && storage.canonicalRoot(chapterScan.sourceNovelDir) !== storage.canonicalRoot(novelDir)) throw Object.assign(new Error('章节扫描后原目标目录已变化，请重新扫描'), { code: 'stale_import_review' });
  const sourceDependencies = chapterScan ? chapterDependencies(chapterScan) : [];
  await checkSourceDependencies(novelDir, sourceDependencies);
  // Reopening an unfinished import restores its decisions, including a partial commit.
  const directory = path.join(paths().root, 'import-merge-sessions');
  const existing = await storage.exclusive(materialRoot(), async () => {
    for (const file of await list(directory, '.json')) {
      const session = getMergeSession(path.basename(file, '.json'));
      if (session.stagingDir === path.resolve(stagingDir) && session.novelId === novelId && session.novelDir === path.resolve(novelDir)) return session;
    }
    return null;
  });
  if (existing) return { sessionId: existing.id, items: existing.items, summary: summaryFor(existing) };

  const items = [];
  const sourceSnapshots = [];
  for (const file of await list(path.join(stagingDir, '.mana', 'analysis-sources'), '.txt')) {
    const relative = `.mana/analysis-sources/${file}`;
    await assertContainedFile(stagingDir, path.join(stagingDir, relative));
    const content = await read(path.join(stagingDir, relative));
    if (`${crypto.createHash('sha256').update(content).digest('hex')}.txt` !== file) throw new Error('分析来源快照身份损坏');
    const baseline = await snapshot(novelDir, relative);
    if (baseline.before !== null && baseline.before !== content) throw new Error('已有分析来源快照内容冲突');
    sourceSnapshots.push({ ...baseline, after: content });
  }
  for (const file of await list(path.join(stagingDir, '.mana', 'reviews'), '.json')) {
    const relative = `.mana/reviews/${file}`;
    await assertContainedFile(stagingDir, path.join(stagingDir, relative));
    const review = JSON.parse(await read(path.join(stagingDir, relative)));
    if (review.state === 'review') throw Object.assign(new Error('请完成候选事实审阅后再合并'), { code: 'unresolved_facts' });
    const content = JSON.stringify({ ...review, sourceRoot: review.sourceRoot || review.root, root: path.resolve(novelDir) }, null, 2);
    const baseline = await snapshot(novelDir, relative);
    if (baseline.before !== null && baseline.before !== content) throw new Error('已有事实审阅来源身份冲突');
    sourceSnapshots.push({ ...baseline, after: content });
  }
  const targetKeys = new Set();
  async function add(relative, content, type, label, options = {}) {
    const key = relative.normalize('NFKC').toLowerCase();
    if (targetKeys.has(key)) throw new Error(`import resources collide at ${relative}`);
    targetKeys.add(key);
    for (const name of await list(path.dirname(path.join(novelDir, relative)), '')) {
      if (name !== path.basename(relative) && name.normalize('NFKC').toLowerCase() === path.basename(relative).normalize('NFKC').toLowerCase()) throw new Error(`cross-platform import collision: ${relative}`);
    }
    const baseline = await snapshot(novelDir, relative);
    const existing = baseline.before;
    items.push({ id: options.id || `resource-${items.length}`, type, label: label || relative, relative,
      severity: existing !== null ? 'normal' : 'minor', leftContent: content, rightContent: existing || '',
      leftSource: 'imported', rightSource: 'existing', resolution: null, resolvedContent: null,
      userNote: '', status: 'pending', ...baseline, ...options });
  }
  // IDs bind resources. Labels only suggest targets for an explicit review decision.
  const oldCharacters = [];
  for (const file of await list(path.join(novelDir, 'characters'), '.json')) {
    if (file.endsWith('.memory.json')) continue;
    await assertContainedFile(novelDir, path.join(novelDir, 'characters', file));
    oldCharacters.push({ file, card: JSON.parse(await read(path.join(novelDir, 'characters', file))) });
  }
  const imported = [];
  for (const file of await list(path.join(stagingDir, 'characters'), '.json')) {
    if (file.endsWith('.memory.json')) continue;
    await assertContainedFile(stagingDir, path.join(stagingDir, 'characters', file));
    imported.push(JSON.parse(await read(path.join(stagingDir, 'characters', file))));
  }
  const usedTargets = new Set();
  for (const card of assignEntityIds(imported, 'character')) {
    const matches = oldCharacters.filter(({ card: old }) => old.id === card.id);
    if (matches.length > 1) throw new Error(`ambiguous character identity: ${card.name}`);
    const old = matches[0];
    const relative = `characters/${old?.file || entityFileName(card.id)}`;
    if (usedTargets.has(relative.normalize('NFKC').toLowerCase())) throw new Error('multiple imported characters map to one target');
    usedTargets.add(relative.normalize('NFKC').toLowerCase());
    const candidate = { schemaVersion: 1, ...(chapterScan ? preserveScanData(old?.card, card) : card), id: old?.card.id || card.id };
    await add(relative, JSON.stringify(candidate, null, 2), 'character', card.name, { characterId: candidate.id, importedCard: card, identityTarget: old?.card.id || null,
      identityCandidates: oldCharacters.map(({ file, card: old }) => ({ id: old.id, name: old.name, relative: `characters/${file}`, card: old })),
      independentCharacterId: old ? `${card.id}-import-${crypto.randomUUID()}` : card.id, defaultRelative: relative, defaultCharacterId: candidate.id });
  }
  // Every persisted import resource is reviewed. Place objects are reviewed as a
  // complete JSON collection so IDs, extra fields and additions survive decisions.
  const domains = [['world', '.md'], ['world', '.json'], ['chapters', '.md'], ['factions', '.json'],
    ['timeline', '.jsonl'], ['outlines', '.md'], ['outlines', '.json'], ['style', '.md'], ['assets', '.json'], ['summaries', '.md']];
  const outlineStore = require('../store/novelData');
  const sourceMaster = path.relative(stagingDir, await outlineStore.resolveOutlineMasterPath(stagingDir)).replaceAll(path.sep, '/');
  const targetMaster = path.relative(novelDir, await outlineStore.resolveOutlineMasterPath(novelDir)).replaceAll(path.sep, '/');
  for (const [domain, extension] of domains) {
    // These chapters are immutable analysis sources, never proposed body edits.
    if (chapterScan && domain === 'chapters') continue;
    for (const file of await listResources(stagingDir, path.join(stagingDir, domain), extension)) {
      await assertContainedFile(stagingDir, path.join(stagingDir, domain, file));
      let content = await read(path.join(stagingDir, domain, file));
      if (!content?.trim()) continue;
      const master = domain === 'outlines' && ['main.md', 'outline.md'].includes(file);
      if (master && `${domain}/${file}` !== sourceMaster) continue;
      const relative = master ? targetMaster : `${domain}/${file}`;
      if (chapterScan && relative === 'world/meta.json') {
        const old = await read(path.join(novelDir, relative));
        if (old !== null) content = JSON.stringify(preserveScanData(JSON.parse(old), JSON.parse(content)), null, 2);
      }
      // Empty staging placeholders do not authorize clearing existing data.
      if (relative === 'world/places.json' && !(JSON.parse(content).places || []).length) continue;
      await add(relative, content, domain === 'chapters' ? 'chapter' : domain === 'outlines' ? 'outline' : domain.replace(/s$/u, ''), relative,
        relative === 'world/lore.md' ? { id: 'world-lore' } : master ? { outlineMaster: true } : {});
    }
  }
  for (const item of items.filter((entry) => entry.type === 'character')) {
    item.identityBaselines = { [item.relative]: { before: item.before, beforeHash: item.beforeHash } };
    const independentRelative = `characters/${entityFileName(item.independentCharacterId)}`;
    item.identityBaselines[independentRelative] = await snapshot(novelDir, independentRelative);
    for (const candidate of item.identityCandidates) item.identityBaselines[candidate.relative] = await snapshot(novelDir, candidate.relative);
  }
  const session = { id: `merge-${crypto.randomUUID()}`, schemaVersion: 2, chapterScan: !!chapterScan, sourceDependencies, sourceSnapshots, stagingDir: path.resolve(stagingDir), stagingId: path.basename(stagingDir),
    novelId, novelDir: path.resolve(novelDir), items, createdAt: new Date().toISOString() };
  return session;
}
async function resolveConflict(id, itemId, decision, { resolvedContent, userNote, matchCharacterId } = {}) {
  const session = mustGet(id); editable(session);
  const item = session.items.find((item) => item.id === itemId);
  if (!item) throw new Error('merge item not found');
  if (!['left', 'right', 'edited', 'ai_merged', 'disputed'].includes(decision)) throw new Error('invalid merge decision');
  if (['edited', 'ai_merged'].includes(decision) && typeof resolvedContent !== 'string') throw new Error('resolved content required');
  if (item.type === 'character' && matchCharacterId !== undefined) {
    const target = matchCharacterId === null ? null : item.identityCandidates?.find((c) => c.id === matchCharacterId);
    if (matchCharacterId !== null && !target) throw new Error('identity target was not offered for review');
    const relative = target?.relative || `characters/${entityFileName(item.independentCharacterId)}`;
    if (session.items.some((other) => other.id !== item.id && other.relative.normalize('NFKC').toLowerCase() === relative.normalize('NFKC').toLowerCase())) throw new Error('multiple imported characters map to one reviewed target');
    // The target keeps its original review baseline; never adopt edits made since preparation.
    item.identityBaselines ||= { [item.relative]: { before: item.before, beforeHash: item.beforeHash } };
    const baseline = item.identityBaselines[relative];
    if (!baseline) throw new Error('identity target lacks reviewed baseline');
    Object.assign(item, baseline, { relative, characterId: target?.id || item.independentCharacterId, identityTarget: target?.id || null });
    item.leftContent = JSON.stringify({ schemaVersion: 1, ...(session.chapterScan ? preserveScanData(target?.card, item.importedCard) : item.importedCard), id: item.characterId }, null, 2);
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
  const session = mustGet(id); editable(session);
  for (const item of session.items.filter((item) => !itemId || item.id === itemId)) {
    Object.assign(item, { resolution: null, resolvedContent: null, userNote: '', status: 'pending' });
  }
  await save(session);
}
function resetAll(id) { return resetItem(id); }
function summaryFor(session) {
  return { total: session.items.length, resolved: session.items.filter((i) => i.status === 'resolved').length,
    disputed: session.items.filter((i) => i.status === 'disputed').length, pending: session.items.filter((i) => i.status === 'pending').length };
}
function getMergeSummary(id) { const s = getMergeSession(id); return s ? summaryFor(s) : null; }
async function commitMerge(id, authority) {
  const session = await storage.exclusive(materialRoot(), () => mustGet(id));
  const run = await authority.read();
  if (session.novelId !== authority.target.id || session.stagingId !== authority.target.importId || storage.canonicalRoot(session.novelDir) !== authority.target.root) throw Object.assign(new Error('合并材料目标与运行身份不一致'), { code: 'recovery_required', retryable: true });
  session.novelDir = authority.target.root;
  const meta = await require('../store/jsonStore').readJson(path.join(session.novelDir, 'novel.json'), null);
  if (meta?.id !== authority.target.id) throw Object.assign(new Error('正式目标项目身份已变化'), { code: 'recovery_required', retryable: true });
  let plan;
  if (run.commitDecision) {
    if (run.commitDecision.id !== id || !run.commitDecision.plan) throw Object.assign(new Error('合并决定缺少已绑定的文件计划'), { code: 'recovery_required', retryable: true });
    plan = structuredClone(run.commitDecision.plan);
  } else {
    const summary = summaryFor(session);
    if (summary.pending || summary.disputed) throw Object.assign(new Error('all imported resources require a resolved decision'), { code: 'unresolved_conflicts', retryable: true });
    if (!session.items.length) throw Object.assign(new Error('import has no resources to merge'), { code: 'empty_merge_plan' });
    const changes = [];
    for (const item of session.items) {
      const after = item.resolution === 'right' ? item.before : item.resolvedContent;
      if (after !== null && item.relative.endsWith('.json')) {
        const object = JSON.parse(after);
        if (item.type === 'character' && object.id !== item.characterId) throw new Error('resolved character identity must match reviewed target');
        if (item.relative === 'world/places.json' && !Array.isArray(object.places)) throw new Error('places must be an array');
      }
      if (after !== null && item.relative.endsWith('.jsonl')) for (const line of after.split('\n').filter(Boolean)) JSON.parse(line);
      changes.push({ relative: item.relative, before: item.before, beforeHash: item.beforeHash, after });
    }
    if (session.items.some(item => item.resolution !== 'right')) changes.push(...(session.sourceSnapshots || []));
    // Read-only source dependencies travel with the durable decision, never as
    // no-op writes to the author's chapters.
    let sourceDependencies = session.sourceDependencies;
    if (session.chapterScan && !sourceDependencies) sourceDependencies = chapterDependencies(JSON.parse(await fsp.readFile(path.join(session.stagingDir, 'novel.json'), 'utf8')).importMeta?.existingChapterScan);
    plan = { id, changes, sourceDependencies: sourceDependencies || [], state: 'prepared' };
  }
  session.plan = plan;
  try {
    const published = await storage.committedReceipt(session.novelDir, plan);
    if (!published) {
      const dependencies = plan.sourceDependencies || session.sourceDependencies || (session.chapterScan ? chapterDependencies(JSON.parse(await fsp.readFile(path.join(session.stagingDir, 'novel.json'), 'utf8')).importMeta?.existingChapterScan) : []);
      await checkSourceDependencies(session.novelDir, dependencies);
    }
    if (!run.commitDecision && !published) {
      for (const item of session.items.filter(item => item.outlineMaster)) {
        const relative = path.relative(session.novelDir, await require('../store/novelData').resolveOutlineMasterPath(session.novelDir)).replaceAll(path.sep, '/');
        if (relative !== item.relative) throw Object.assign(new Error('审阅后总纲存储入口已变化，请重新审阅'), { code: 'stale_import_review', retryable: true });
      }
      for (const item of plan.changes) if ((await snapshot(session.novelDir, item.relative)).beforeHash !== item.beforeHash) throw Object.assign(new Error(`审阅后资源已变化：${item.relative}`), { code: 'stale_import_review', retryable: true });
    }
    await authority.decide({ id, kind: 'merge', sessionId: id, novelId: authority.target.id, importId: authority.target.importId, targetDir: authority.target.root, plan });
    await save(session);
    const receipt = await commitPlan(session.novelDir, plan, () => save(session));
    await require('../store/novelData').rebuildCharacterIndex(session.novelDir);
    session.receipt = { ...receipt, novelId: session.novelId, stagingId: session.stagingId, targetDir: session.novelDir }; await save(session);
    return session.receipt;
  } catch (error) {
    if (error.code === 'stale_import_review' && !run.commitDecision) {
      delete session.plan;
      for (const item of session.items) {
        const relative = item.outlineMaster ? path.relative(session.novelDir, await require('../store/novelData').resolveOutlineMasterPath(session.novelDir)).replaceAll(path.sep, '/') : item.relative;
        const current = await snapshot(session.novelDir, relative);
        if (relative !== item.relative || current.beforeHash !== item.beforeHash) Object.assign(item, current, { label: item.outlineMaster ? relative : item.label, rightContent: current.before || '', resolution: null, resolvedContent: null, status: 'pending' });
      }
      await authority.stale(session, error);
    }
    throw error;
  }
}

async function prepareSession(stagingDir, novelId, novelDir) {
  const lock = path.join(paths().root, 'import-merge-executions', 'prepare-' + storage.hash(`${path.resolve(stagingDir)}:${novelId}`));
  return storage.exclusive(lock, async () => {
    const session = await storage.transaction(stagingDir, () => storage.transaction(novelDir, () => buildMergeSession(stagingDir, novelId, novelDir)));
    if (session.sessionId) return session;
    await save(session);
    return { sessionId: session.id, items: session.items, summary: summaryFor(session) };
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
      await require('./stagingProject').updateStagingStatus(authority.target.importId, 'merged');
      return receipt;
    });
  });
}

async function legacyDecision(importId) {
  const candidates = await storage.exclusive(materialRoot(), async () => (await list(materialRoot(), '.json')).map((name) => getMergeSession(path.basename(name, '.json'))).filter((s) => s.stagingId === importId && s.plan));
  const decisions = [];
  for (const s of candidates) {
    const receipt = await storage.committedReceipt(s.novelDir, s.plan);
    if (receipt) decisions.push({ id: s.id, kind: 'merge', sessionId: s.id, novelId: s.novelId, importId, targetDir: storage.canonicalRoot(s.novelDir), plan: s.plan, receipt: { ...receipt, novelId: s.novelId, stagingId: importId, targetDir: storage.canonicalRoot(s.novelDir) } });
  }
  if (decisions.length > 1) throw Object.assign(new Error('旧导入有多个已提交合并，需核对运行身份'), { code: 'recovery_required', retryable: true });
  return decisions[0] || null;
}
const service = () => new (require('./importSaga').ImportSagaService)();
async function createMergeSession(stagingDir, novelId, novelDir) { return service().createMerge(path.basename(stagingDir), novelId, { legacy: true, novelDir }); }
async function decideSession(id, itemId, decision, options) { return service().resolveSession(id, itemId, decision, options); }
async function finalizeMerge(id) { return service().finalizeSession(id); }
module.exports = {
  createMergeSession, getMergeSession: (id) => storage.exclusive(materialRoot(), () => getMergeSession(id)), getMergeSummary: (id) => storage.exclusive(materialRoot(), () => getMergeSummary(id)), finalizeMerge,
  readSession: getMergeSession, materialRoot, saveMaterial: save,
  resolveConflict: decideSession, resetAll: (id) => service().resetSession(id), resetItem: (id, itemId) => service().resetSession(id, itemId),
  prepareSession, executeMerge, legacyDecision, applyDecision: resolveConflict, resetChoices: resetItem,
};
