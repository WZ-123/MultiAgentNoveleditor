'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { timelineEventIdKey } = require('../store/novelData');
const { assertContainedFile, readProjectText, readOptionalProjectText } = require('../store/entityIdentity');
const { finishReads } = require('../store/projectTransactions');
const { readTimelineResources, readWorkspaceResources, parseResourceRef, assertTimelineRepresentation } = require('../mcp/novelResources');

function workspaceKey(novelId) {
  return crypto.createHash('sha256').update(String(novelId || '')).digest('hex').slice(0, 20);
}

function resourceRelativePath(resourceRef) {
  const parsed = parseResourceRef(resourceRef);
  if (parsed.kind === 'novel') return 'novel/meta.json';
  if (parsed.kind === 'chapter') return `chapters/${parsed.key}`;
  if (parsed.kind === 'chapter-summary') return `summaries/${parsed.key}`;
  if (parsed.kind === 'character') return `characters/${parsed.key}.json`;
  if (parsed.kind === 'character-memory') return `character-memories/${parsed.key}.json`;
  if (parsed.kind === 'asset') return `assets/${parsed.key}.json`;
  if (parsed.kind === 'timeline') return 'timeline/events.json';
  if (parsed.kind === 'timeline-event') return `timeline/event-${encodeURIComponent(parsed.key)}.json`;
  if (parsed.kind === 'style') return 'style/memory.md';
  if (parsed.kind === 'world') return parsed.key === 'lore' ? 'world/lore.md' : 'world/places.json';
  if (parsed.kind === 'outline' && parsed.key === 'chapter') return `outlines/chapter-v${String(parsed.volumeIndex).padStart(3, '0')}-s${String(parsed.sectionIndex).padStart(3, '0')}-c${String(parsed.chapterIndex).padStart(3, '0')}.md`;
  if (parsed.kind === 'outline') return parsed.key === 'master' ? 'outlines/master.md' : `outlines/${parsed.key}.json`;
  throw new Error(`该资源不能映射为原生工作区文件：${resourceRef}`);
}

function resourceRefFromRelativePath(value) {
  const relative = String(value || '').replaceAll('\\', '/').replace(/^\.\//u, '');
  let match;
  if (relative === 'novel/meta.json') return 'novel:meta';
  if ((match = relative.match(/^chapters\/([^/]+\.md)$/u))) return `chapter:${match[1]}`;
  if ((match = relative.match(/^summaries\/([^/]+\.md)$/u))) return `chapter-summary:${match[1]}`;
  if ((match = relative.match(/^characters\/([^/]+)\.json$/u))) return `character:${match[1]}`;
  if ((match = relative.match(/^character-memories\/([^/]+)\.json$/u))) return `character-memory:${match[1]}`;
  if ((match = relative.match(/^assets\/([^/]+)\.json$/u))) return `asset:${match[1]}`;
  if (relative === 'timeline/events.json') return 'timeline:all';
  if ((match = relative.match(/^timeline\/event-(.+)\.json$/u))) return `timeline:event:${decodeURIComponent(match[1])}`;
  if (relative === 'style/memory.md') return 'style:memory';
  if (relative === 'world/lore.md') return 'world:lore';
  if (relative === 'world/places.json') return 'world:places';
  if (relative === 'outlines/master.md') return 'outline:master';
  if ((match = relative.match(/^outlines\/chapter-v(\d+)-s(\d+)-c(\d+)\.md$/u))) return `outline:chapter:${Number(match[1])}:${Number(match[2])}:${Number(match[3])}`;
  if ((match = relative.match(/^outlines\/volume-(\d+)\/section-(\d+)\/chapter-(\d+)\.md$/u))) return `outline:chapter:${Number(match[1])}:${Number(match[2])}:${Number(match[3])}`;
  if (relative === 'outlines/nodes.json') return 'outline:nodes';
  if (relative === 'outlines/hierarchy.json') return 'outline:hierarchy';
  throw new Error(`原生补丁包含未知小说文件：${relative}`);
}

// A vanished or replaced workspace is not a request to delete every resource.
// Start at the managed parent, allowing system aliases such as /var above it.
async function checkWorkspaceRoot(root, expected, allowMissing = false) {
  const stat = await assertContainedFile(path.dirname(root), root);
  if (!stat && allowMissing) return;
  const identity = stat && `${stat.dev}:${stat.ino}`;
  if (!stat?.isDirectory() || (expected && identity !== expected)) {
    throw Object.assign(new Error('原生小说工作区已丢失或被替换'), { code: 'workspace_unavailable' });
  }
  return identity;
}

async function listFiles(root, current = root) {
  const entries = await fsp.readdir(current, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error('原生小说工作区不允许符号链接');
    if (entry.isDirectory()) files.push(...await listFiles(root, absolute));
    else if (entry.isFile()) files.push(path.relative(root, absolute).replaceAll(path.sep, '/'));
    else throw new Error(`原生小说工作区包含不支持的文件类型：${entry.name}`);
  }
  return files.sort();
}

function pathConflict(name) {
  return Object.assign(new Error(`原生工作区重复映射资源或文件名冲突：${name}，请检查编号、大小写和等价字符`), {
    code: 'workspace_path_conflict',
  });
}

async function createMirror(target, content) {
  // The volume decides which spellings refer to the same file.
  try {
    await fsp.writeFile(target, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw pathConflict(path.basename(target));
    throw error;
  }
}

// Whole-timeline edits add event mirrors only after the formal commit. Check
// conflicts beforehand. Encoded event filenames are ASCII, so only differing
// case needs a filesystem probe. Repeated refs denote the same projection.
async function checkEventPaths(root, refs) {
  const names = new Map();
  const possibleAliases = new Set();
  for (const ref of refs) {
    if (!ref.startsWith('timeline:event:')) continue;
    const name = path.basename(resourceRelativePath(ref));
    const key = name.toLowerCase();
    const first = names.get(key);
    if (!first) names.set(key, name);
    else if (first !== name) {
      possibleAliases.add(first);
      possibleAliases.add(name);
    }
  }
  if (!possibleAliases.size) return;
  const probe = await fsp.mkdtemp(path.join(path.dirname(root), '.event-paths-'));
  try {
    for (const name of possibleAliases) await createMirror(path.join(probe, name), '');
  } finally {
    await fsp.rm(probe, { recursive: true, force: true });
  }
}

async function syncNativeNovelWorkspace(entry, workspacesRoot) {
  const root = path.join(workspacesRoot, workspaceKey(entry.id));
  await fsp.mkdir(workspacesRoot, { recursive: true, mode: 0o700 });
  if (await checkWorkspaceRoot(root, null, true)) await fsp.rm(root, { recursive: true });
  await fsp.mkdir(root, { mode: 0o700 });
  const rootIdentity = await checkWorkspaceRoot(root);
  const directories = new Set();
  const snapshots = new Map();
  const resources = await readWorkspaceResources(entry);
  await checkWorkspaceRoot(root, rootIdentity);
  for (const resource of resources) {
    const relativePath = resourceRelativePath(resource.resourceRef);
    const prior = snapshots.get(resource.resourceRef);
    // Numeric and string event IDs can project the same first row. The full
    // timeline still contains both original records.
    if (prior && resource.resourceRef.startsWith('timeline:event:') && prior.content === resource.content) continue;
    if (prior || resourceRefFromRelativePath(relativePath) !== resource.resourceRef) {
      throw pathConflict(relativePath);
    }
    const target = path.join(root, relativePath);
    const directory = path.dirname(target);
    if (!directories.has(directory)) {
      await fsp.mkdir(directory, { mode: 0o700 });
      directories.add(directory);
    }
    await createMirror(target, resource.content);
    snapshots.set(resource.resourceRef, { ...resource, relativePath });
  }
  return { root, rootIdentity, snapshots };
}

function isTimelineRef(ref) {
  return ref === 'timeline:all' || ref.startsWith('timeline:event:');
}

async function refreshTimelineMirrors(entry, workspace, changedRefs) {
  if (!changedRefs.some(isTimelineRef)) return;
  try {
    await updateTimelineMirrors(entry, workspace, new Set(changedRefs));
  } catch (error) {
    error.message = '正式修改已保存，时间线镜像刷新失败。' + error.message;
    error.details = { ...error.details, stage: 'workspace_refresh' };
    throw error;
  }
}

async function updateTimelineMirrors(entry, { root, rootIdentity, snapshots }, changedRefs) {
  await checkWorkspaceRoot(root, rootIdentity);
  const resources = await readTimelineResources(entry);
  const directory = path.join(root, 'timeline');
  const exists = await assertContainedFile(root, directory);
  const paths = new Map();
  for (const relativePath of exists ? await listFiles(root, directory) : []) {
    const ref = resourceRefFromRelativePath(relativePath);
    if (paths.has(ref)) throw pathConflict(relativePath);
    paths.set(ref, relativePath);
  }

  // A clean obsolete mirror can release its path for a case-only rename.
  // Check the entire new collection first, then remove before creating.
  await checkEventPaths(root, resources.keys());
  const obsolete = [...snapshots.keys()].filter(ref => isTimelineRef(ref) && !resources.has(ref));
  for (const ref of [...obsolete, ...resources.keys()]) {
    if (changedRefs.has(ref)) continue;
    const relativePath = paths.get(ref) ?? resourceRelativePath(ref);
    const target = path.join(root, relativePath);
    const prior = snapshots.get(ref);
    const resource = resources.get(ref);
    if (prior && resource && prior.content === resource.content && prior.sourceHash === resource.sourceHash
        && prior.relativePath === relativePath) continue;
    const mirror = await readOptionalProjectText(root, target);
    if (mirror !== null && !paths.has(ref)) throw pathConflict(relativePath);
    // Local creates, edits and deletions retain their unapproved baseline.
    if (mirror !== (prior?.content ?? null)) continue;
    if (!resource) {
      await fsp.rm(target, { force: true });
      snapshots.delete(ref);
      continue;
    }
    if (prior) {
      // Replace the directory entry, never truncate a possibly shared inode.
      // Encoded event names can already be near the volume's filename limit.
      const temporary = path.join(directory, '.event-' + crypto.randomUUID());
      await createMirror(temporary, resource.content);
      try { await fsp.rename(temporary, target); }
      catch (error) { await fsp.rm(temporary, { force: true }); throw error; }
    } else {
      await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
      await createMirror(target, resource.content);
    }
    snapshots.set(ref, { ...resource, relativePath });
  }
}

async function collectNativeNovelChanges(workspace) {
  await checkWorkspaceRoot(workspace.root, workspace.rootIdentity);
  const currentFiles = await listFiles(workspace.root);
  const currentRefs = new Set();
  const changes = [];
  for (let i = 0; i < currentFiles.length; i += 16) {
    const batch = currentFiles.slice(i, i + 16);
    const results = await finishReads(batch.map(async relativePath => {
      const resourceRef = resourceRefFromRelativePath(relativePath);
      if (currentRefs.has(resourceRef)) throw pathConflict(resourceRef);
      currentRefs.add(resourceRef);
      const content = await readProjectText(workspace.root, path.join(workspace.root, relativePath));
      const before = workspace.snapshots.get(resourceRef);
      if (!before) return { resourceRef, mode: 'create', content };
      if (content !== before.content) return { resourceRef, baseHash: before.sourceHash, mode: 'replace', content };
    }));
    changes.push(...results.filter(Boolean));
  }
  for (const [resourceRef, before] of workspace.snapshots) {
    if (!currentRefs.has(resourceRef)) changes.push({ resourceRef, baseHash: before.sourceHash, mode: 'delete' });
  }
  assertTimelineRepresentation(changes.map(c=>c.resourceRef));
  const timeline = changes.find(change => change.resourceRef === 'timeline:all' && change.mode !== 'delete');
  if (timeline) {
    let events;
    try { events = JSON.parse(timeline.content); }
    catch { throw new Error('timeline:all 必须是有效 JSON'); }
    if (Array.isArray(events)) {
      const ids = events.map(event => timelineEventIdKey(event?.id)).filter(id => id !== null);
      await checkEventPaths(workspace.root, ids.map(id => 'timeline:event:' + id));
    }
  } else if (changes.some(change => change.resourceRef.startsWith('timeline:event:'))) {
    // Compatible percent-encoded spellings must also fit the next canonical sync.
    await checkEventPaths(workspace.root, currentRefs);
  }
  return changes.sort((left, right) => left.resourceRef.localeCompare(right.resourceRef, 'zh-CN'));
}

module.exports = {
  collectNativeNovelChanges,
  refreshTimelineMirrors,
  resourceRefFromRelativePath,
  resourceRelativePath,
  syncNativeNovelWorkspace,
  workspaceKey,
};
