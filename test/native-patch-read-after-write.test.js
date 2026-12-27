'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function checkAssetTransactions(entry) {
  const data = require('../src/main/store/novelData');
  const { readResource, writeResource } = require('../src/main/mcp/novelResources');
  const { prepareChanges, applyPrepared, recoverIncompleteTransactions } = require('../src/main/mcp/mutationService');
  const { syncEntry } = require('../src/main/sync/offlineSync');
  const ref = 'asset:a';
  for (const id of ['a', 'b']) await data.upsertAsset(entry.dir, {
    id, name: id, extension: { origin: 'asset-origin-' + id }, grantedTo: [{ charId: 'lin', note: 'grant-note' }],
  });
  const before = await readResource(entry, ref);
  const other = await readResource(entry, 'asset:b');
  const original = JSON.parse(before.content);
  const replace = { resourceRef: ref, mode: 'replace', baseHash: before.sourceHash };
  const prepare = change => prepareChanges(entry, { reason: '资产改名', changes: [change] });
  const rename = await prepare({ ...replace, content: JSON.stringify({ ...original, name: '新名称' }) + '\n' });
  await applyPrepared(entry, rename);
  const renamed = await readResource(entry, ref);
  assert.equal(renamed.content, rename.preview[0].after);
  assert.equal(renamed.sourceHash, rename.preview[0].afterHash);
  assert.deepEqual(JSON.parse(renamed.content), { ...original, name: '新名称' });
  replace.baseHash = renamed.sourceHash;
  for (const content of ['{', '[]', 'null', '{}', '{"id":"b"}', '{"id":"a","grantedTo":"lost"}', '{"id":"a","aliases":false}', '{"id":"a","grantedTo":[{}]}', '{"id":"a","exclusive":"false"}', '{"id":"a","name":{}}']) {
    await assert.rejects(prepare({ ...replace, content }), /asset:a/);
  }
  await assert.rejects(writeResource(entry, ref, other.content), /asset:a/);
  await assert.rejects(writeResource(entry, ref, { id: 'a', name: '局部输入' }), /asset:a/);
  await assert.rejects(readResource(entry, 'asset: a'), /invalid/);
  assert.deepEqual(await readResource(entry, 'asset:b'), other);
  const create = { resourceRef: 'asset:c', mode: 'create', content: '{"id":"c","name":"新物件"}\n' };
  const created = await prepare(create);
  assert.deepEqual(created.preview, (await prepare(create)).preview);
  await applyPrepared(entry, created);
  const c = await readResource(entry, 'asset:c');
  assert.equal(c.sourceHash, created.preview[0].afterHash);
  assert.equal(Object.hasOwn(JSON.parse(c.content), 'updatedAt'), false);
  // Reopen a prepared journal after the item reached disk. Restoring the exact
  // prior snapshot must remove the new extension and reinstate the lost grant.
  const staged = await prepare({ ...replace, content: { id: 'a', temporary: true, grantedTo: [] } });
  await applyPrepared(entry, staged);
  const walFile = path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json');
  const wal = JSON.parse(await fs.readFile(walFile, 'utf8'));
  wal.transactions.at(-1).status = 'prepared';
  await fs.writeFile(walFile, JSON.stringify(wal));
  await recoverIncompleteTransactions();
  assert.deepEqual(await readResource(entry, ref), renamed);
  const change = { ...replace, content: '{"id":"a","name":"离线改名"}\n' };
  const pending = await require('../src/main/store/offlineLog').appendEntry({ novelId: entry.id, type: 'asset', change });
  const receipt = await syncEntry(entry.id, pending.id);
  assert.deepEqual(await syncEntry(entry.id, pending.id), receipt);
  const offline = await readResource(entry, ref);
  assert.equal(offline.sourceHash, receipt.afterHash);
  assert.deepEqual(JSON.parse(offline.content), { ...original, name: '离线改名' });
  const manual = await data.upsertAsset(entry.dir, { id: 'a', description: '手动更新' });
  assert.notEqual(manual.updatedAt, original.updatedAt);
  assert.deepEqual(manual.grantedTo, original.grantedTo);
  await assert.rejects(prepare(change), { code: 'stale_hash' });
}

async function checkAssetPreparation(entry, workspace) {
  const runs = require('../src/main/store/chatRuns');
  const { prepareNovelPatch } = require('../src/main/mcp/writingTools');
  const { readResource } = require('../src/main/mcp/novelResources');
  const { hash } = require('../src/main/codex-runtime/contracts');
  const ref = 'asset:a';
  const resource = await readResource(entry, ref);
  const runId = 'asset-preparation';
  await runs.save({ runId, novelId: entry.id, status: 'running', version: 1, workspaceRoot: workspace.root,
    items: [], taskConstraints: { operation: 'edit', targetResourceRefs: [ref] } });
  const ctx = { novel: entry, novelDir: entry.dir, expectedRunId: runId };
  const change = { resourceRef: ref, baseHash: resource.sourceHash, content: '{"id":"a","name":"待批准"}' };
  const prep = await prepareNovelPatch({ changes: [change] }, ctx);
  const material = (await runs.get(runId)).writingPreparations[prep.preparationId];
  const expected = { ...JSON.parse(resource.content), name: '待批准' };
  assert.deepEqual(JSON.parse(material.contents[ref]), expected);
  assert.equal(material.expectedResources[0].hash, hash(JSON.stringify(expected, null, 2)));
  assert.equal((await prepareNovelPatch({ preparationId: prep.preparationId }, ctx)).patch, prep.patch);
  await assert.rejects(prepareNovelPatch({ changes: [{ ...change, content: '{"id":"b"}' }] }, ctx), /asset:a/);
  assert.equal((await readResource(entry, ref)).sourceHash, resource.sourceHash);

  // Reusing a frozen postwrite review bypasses the regular review loop.
  const candidate = { preparationId: material.id, revision: material.revision };
  const run = { runId, entry,
    preparationStage: { phase: 'native_commit', postwrite: { phase: 'completed' }, candidate },
    reviewSubmission: { origin: 'host_readonly_analysis', candidate, report: {} },
  };
  const preview = [];
  const evidence = [{ resourceRef: ref, mode: 'replace', beforeContent: 'partial mirror', beforeHash: resource.sourceHash,
    afterContent: material.contents[ref], afterHash: material.expectedResources[0].mirrorHash }];
  const review = await require('../src/main/codex-runtime/candidateDelivery').reviewNativeCandidate({}, run, evidence, { preview });
  assert.equal(review.source, 'frozen_postwrite');
  assert.deepEqual(preview, [{ resourceRef: ref, mode: 'replace', before: resource.content, after: JSON.stringify(expected, null, 2) }]);
  assert.equal(evidence[0].beforeContent, 'partial mirror');
}

async function checkHierarchyWrites(dir) {
  const data = require('../src/main/store/novelData');
  const { novelPaths, outlineVolumePath, outlineSectionPath, outlineChapterPath } = require('../src/main/store/paths');
  const np = novelPaths(dir);
  const volume = outlineVolumePath(dir, 1);
  const section = outlineSectionPath(dir, 1, 1);
  const chapter = outlineChapterPath(dir, 1, 1, 1);
  const files = [volume, section, chapter, np.outlineMaster, np.outlineNodes];
  const snapshot = () => Promise.all(files.map(file => fs.readFile(file)));
  const original = await snapshot();
  const input = { master: [], volumes: [{ volumeIndex: 1, sections: [{ sectionIndex: 1,
    chapterOutlines: [{ chapterIndex: 1, title: '新详纲', scenes: [] }] }] }] };
  const external = path.join(path.dirname(dir), 'hand-written.md');
  await fs.writeFile(external, '另一本书的手稿');
  for (const file of [volume, section, chapter]) {
    await fs.unlink(file);
    await fs.link(external, file);
    await assert.rejects(data.writeHierarchicalOutline(dir, input), { code: 'invalid_resource_name' });
    assert.equal((await fs.stat(file)).ino, (await fs.stat(external)).ino);
    await fs.unlink(file);
    await fs.writeFile(file, original[files.indexOf(file)]);
    assert.deepEqual(await snapshot(), original);
  }
  await fs.writeFile(chapter, Buffer.of(0xff));
  const broken = await snapshot();
  const withNewVolume = { ...input, volumes: [{ volumeIndex: 2, sections: [{ sectionIndex: 1 }] }, ...input.volumes] };
  await assert.rejects(data.writeHierarchicalOutline(dir, withNewVolume), { code: 'invalid_utf8' });
  assert.deepEqual(await snapshot(), broken, 'a late chapter error must not leave any changed documents');
  await assert.rejects(fs.stat(path.dirname(outlineVolumePath(dir, 2))), { code: 'ENOENT' }, 'an empty directory would still appear as a new volume');
  await fs.writeFile(chapter, original[2]);

  const redirect = path.join(path.dirname(dir), 'other-book');
  await fs.mkdir(redirect);
  const nextVolume = path.dirname(outlineVolumePath(dir, 2));
  await fs.symlink(redirect, nextVolume, 'dir');
  await assert.rejects(data.writeHierarchicalOutline(dir, withNewVolume), { code: 'invalid_resource_name' });
  assert.deepEqual(await fs.readdir(redirect), []);
  await fs.unlink(nextVolume);
  assert.deepEqual(await snapshot(), original);

  const storage = require('../src/main/store/projectTransactions');
  const writeFile = storage.writeFile;
  storage.writeFile = async (file, ...args) => {
    if (file === np.outlineMaster) throw new Error('模拟总纲保存失败');
    return writeFile(file, ...args);
  };
  try { await assert.rejects(data.writeHierarchicalOutline(dir, input), /模拟总纲保存失败/); }
  finally { storage.writeFile = writeFile; }
  assert.deepEqual(await snapshot(), original, 'a failed final write must restore all earlier files');

  for (const index of [-1, 1.5, '1/../../elsewhere', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(data.writeHierarchicalOutline(dir, { volumes: [{ volumeIndex: index }] }));
    await assert.rejects(data.writeOutlineNodesToHierarchy(dir, [{ volumeIndex: index, sectionIndex: 1, chapterIndex: 1 }]));
  }
  await assert.rejects(fs.stat(path.join(dir, 'elsewhere')), { code: 'ENOENT' });
  for (const key of ['volumeIndex', 'sectionIndex', 'chapterIndex']) {
    const duplicate = structuredClone(input);
    const volumeList = duplicate.volumes;
    const sections = volumeList[0].sections;
    const list = key === 'volumeIndex' ? volumeList : key === 'sectionIndex' ? sections : sections[0].chapterOutlines;
    list.push({ [key]: '001' });
    await assert.rejects(data.writeHierarchicalOutline(dir, duplicate), /重复/);
  }
  assert.deepEqual(await snapshot(), original);
  assert.deepEqual((await data.listOutlineHierarchy(dir)).volumes, [1]);
  const old = '0001';
  await data.writeHierarchicalOutline(dir, { volumes: [{ volumeIndex: old }] });
  assert.equal(await data.readOutlineVolume(dir, old), '# 第0001卷：\n');
  assert.deepEqual(await fs.readFile(volume), original[0]);
  const scenes = ['先', '后'].map((title, index) => ({ title, volumeIndex: index ? '001' : 1, sectionIndex: 1, chapterIndex: 1 }));
  await data.writeOutlineNodesToHierarchy(dir, scenes);
  assert.match(await data.readOutlineChapter(dir, 1, 1, 1), /## 先\n[\s\S]*## 后\n/);
  assert.deepEqual((await data.readOutlineNodes(dir)).nodes.slice(-2).map(node => node.title), ['先', '后']);
}

async function checkOutlineTransactions(entry) {
  const data = require('../src/main/store/novelData');
  const { readResource, writeResource, deleteResource, stableJson } = require('../src/main/mcp/novelResources');
  const { prepareChanges, applyPrepared, recoverIncompleteTransactions } = require('../src/main/mcp/mutationService');
  const ref = 'outline:nodes';
  const nodesFile = require('../src/main/store/paths').novelPaths(entry.dir).outlineNodes;
  const prepare = (...changes) => prepareChanges(entry, { reason: '只修改节点', changes });
  const document = { schemaVersion: 1, nodes: [{ title: '原节点', custom: { kept: true } }], extension: 7 };
  const create = { resourceRef: ref, mode: 'create', content: JSON.stringify(document) + '\n' };
  const master = '用户总纲\n保留原文。\n';
  await data.writeOutlineMaster(entry.dir, master);
  const style = await readResource(entry, 'style:memory');
  const walFile = path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json');
  const failed = await prepare(create, { resourceRef: 'style:memory', mode: 'delete', baseHash: style.sourceHash });
  await assert.rejects(applyPrepared(entry, failed), { code: 'unsupported_resource_deletion' });
  assert.equal(JSON.parse(await fs.readFile(walFile)).transactions.at(-1).status, 'rolled_back');
  await assert.rejects(fs.stat(nodesFile), { code: 'ENOENT' });
  await applyPrepared(entry, await prepare(create));
  const wal = JSON.parse(await fs.readFile(walFile));
  wal.transactions.at(-1).status = 'prepared';
  await fs.writeFile(walFile, JSON.stringify(wal));
  await recoverIncompleteTransactions();
  await assert.rejects(fs.stat(nodesFile), { code: 'ENOENT' });
  assert.equal(await data.readOutlineMaster(entry.dir), master);

  const generated = path.join(path.dirname(entry.dir), 'generated');
  await data.writeHierarchicalOutline(generated, {
    master: [{ title: '生成卷', volumeIndex: 1 }],
    volumes: [{ volumeIndex: 1, sections: [{ sectionIndex: 1, chapterOutlines: [
      { chapterIndex: 1, scenes: [{ title: '生成场景', characters: ['lin'], needBackground: true }] },
    ] }] }],
  });
  assert.match(await data.readOutlineMaster(generated), /生成卷/);
  assert.match((await readResource({ dir: generated }, 'outline:chapter:1:1:1')).content, /生成场景/);
  assert.equal((await data.readOutlineNodes(generated)).nodes[0].title, '生成场景');
  await checkHierarchyWrites(generated);

  await data.writeOutlineNodes(entry.dir, [{ title: '生成节点' }]);
  assert.match(await data.readOutlineMaster(entry.dir), /生成节点/);
  await data.writeOutlineMaster(entry.dir, master);
  const original = await readResource(entry, ref);
  const cleared = { resourceRef: ref, mode: 'replace', baseHash: original.sourceHash, content: stableJson({ schemaVersion: 1, nodes: [] }) };
  await applyPrepared(entry, await prepare(cleared));
  assert.equal(await data.readOutlineMaster(entry.dir), master);
  assert.deepEqual((await data.readOutlineNodes(entry.dir)).nodes, []);
  const replace = { ...cleared, baseHash: (await readResource(entry, ref)).sourceHash };
  for (const content of ['{', 'null', '[]', '{}', '{"nodes":false}', '{"nodes":[null]}', '{"nodes":[{"title":{}}]}', '{"schemaVersion":2,"nodes":[]}']) {
    await assert.rejects(prepare({ ...replace, content }), /outline:nodes/);
    await assert.rejects(writeResource(entry, ref, content));
  }
  await assert.rejects(prepare({ ...replace, mode: 'delete' }));
  await assert.rejects(deleteResource(entry, ref), { code: 'unsupported_resource_deletion' });
  const update = await prepare({ ...replace, content: create.content });
  assert.equal(update.preview[0].after, stableJson(document));
  await applyPrepared(entry, update);
  const saved = await readResource(entry, ref);
  assert.equal(saved.sourceHash, update.preview[0].afterHash);
  assert.equal(saved.content, stableJson(document));
  await assert.rejects(prepare(replace), { code: 'stale_hash' });
  const index = await readResource(entry, 'outline:hierarchy');
  assert.deepEqual(JSON.parse(index.content), { volumes: [], sections: [], chapters: [] });
  for (const content of [index.content, { volumes: [{ volumeIndex: 1 }] }]) {
    await assert.rejects(prepare({ resourceRef: index.resourceRef, mode: 'replace', baseHash: index.sourceHash, content }), /outline:hierarchy/);
    await assert.rejects(writeResource(entry, index.resourceRef, content), /outline:hierarchy/);
  }
  assert.deepEqual(await readResource(entry, ref), saved);
  assert.equal(await data.readOutlineMaster(entry.dir), master);
  assert.deepEqual(await readResource(entry, index.resourceRef), index);

  const legacy = { nodes: [{ title: '历史节点', actualBeats: ['保留'] }], custom: { kept: true } };
  await fs.writeFile(nodesFile, stableJson(legacy));
  const legacySource = await readResource(entry, ref);
  const failedUpdate = await prepare({ ...replace, baseHash: legacySource.sourceHash }, { resourceRef: 'style:memory', mode: 'delete', baseHash: style.sourceHash });
  await assert.rejects(applyPrepared(entry, failedUpdate), { code: 'unsupported_resource_deletion' });
  assert.deepEqual(await data.readOutlineNodes(entry.dir), legacy);
  assert.equal(await data.readOutlineMaster(entry.dir), master);

  for (const bad of ['{', 'null', '[]', '{"nodes":"bad"}', '{"nodes":[false]}', '{"schemaVersion":2,"nodes":[]}']) {
    await fs.writeFile(nodesFile, bad);
    await assert.rejects(readResource(entry, ref));
    await assert.rejects(writeResource(entry, ref, document));
    assert.equal(await fs.readFile(nodesFile, 'utf8'), bad);
  }
  const invalidBytes = Buffer.concat([Buffer.from('{"nodes":[],"ext":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  await fs.writeFile(nodesFile, invalidBytes);
  await assert.rejects(writeResource(entry, ref, document), { code: 'invalid_utf8' });
  assert.deepEqual(await fs.readFile(nodesFile), invalidBytes);
  const other = path.join(path.dirname(entry.dir), 'other-outline.json');
  await fs.writeFile(other, saved.content);
  await fs.unlink(nodesFile);
  for (const link of [fs.symlink, fs.link]) {
    await link(other, nodesFile);
    await assert.rejects(readResource(entry, ref));
    await assert.rejects(writeResource(entry, ref, { schemaVersion: 1, nodes: [] }));
    assert.equal((await fs.stat(nodesFile)).ino, (await fs.stat(other)).ino);
    await fs.unlink(nodesFile);
  }
  await fs.writeFile(nodesFile, saved.content);
}

async function run(tmp) {
  process.env.MANA_USER_DATA_ROOT = path.join(tmp, 'user-data');
  const novels = require('../src/main/store/novels');
  const novelData = require('../src/main/store/novelData');
  const { readResource } = require('../src/main/mcp/novelResources');
  const { getToolByName } = require('../src/main/mcp/tools');
  const { syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const novel = await novels.createNovel({ title: '批准后即时可读', dir: path.join(tmp, 'novel') });
  const entry = { id: novel.id, dir: novel.dir };
  await novelData.writeCharacter(novel.dir, { id: 'lin', name: '林岚', role: '主角', personality: '谨慎', relationships: {} });
  await novelData.writeCharacter(novel.dir, { id: 'su', name: '苏绾', role: '同伴', personality: '直率', relationships: {} });
  await novelData.writeCharacterMemory(novel.dir, { characterId: 'lin' });
  await checkAssetTransactions(entry);
  await checkOutlineTransactions(entry);
  const workspace = await syncNativeNovelWorkspace(entry, path.join(tmp, 'workspaces'));
  await checkAssetPreparation(entry, workspace);
  const service = new CodexSessionService();
  require('./fixtures/candidate-reviewer')(service);
  const notifications = [];
  service.on('event', event => notifications.push(event));
  const active = {
    runId: 'test-run', threadId: 'thread', turnId: 'turn', entry, workspace,
    nativeFileItems: new Map(), approvedFileItems: new Map(), completedFileItems: new Set(),
    committedResources: [], taskConstraints: { allowedWriteResourceRefs: [] },
    items: [], text: '', persistence: 'one-shot',
  };
  service.activeRuns.set(active.runId, active);
  const chapterPath = path.join(workspace.root, 'chapters', 'chapter-001.md');
  await fs.mkdir(path.dirname(chapterPath), { recursive: true });
  await fs.mkdir(path.join(workspace.root, 'characters'), { recursive: true });
  await fs.writeFile(chapterPath, '她走进雨里。\n');
  await fs.writeFile(path.join(workspace.root, 'characters', 'jiangzhao.json'), '{"id":"jiangzhao","name":"江照"}\n');
  const completedPatch = async (id, fileChanges, beforeApproval) => {
    const approval = service._handleServerRequest('item/fileChange/requestApproval', {
      threadId: 'thread', turnId: 'turn', itemId: id,
      fileChanges,
    });
    for (let attempt = 0; attempt < 50 && !service.pendingConfirmations.has(`test-run:native:${id}`); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await beforeApproval?.();
    await service.resolveConfirmation({ confirmationId: `test-run:native:${id}`, accept: true });
    await approval;
    await service._onNotification({ method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'fileChange', id, status: 'completed', changes: fileChanges } } });
  };
  await completedPatch('patch-1', [
    { path: 'chapters/chapter-001.md', kind: { type: 'add' }, diff: '她走进雨里。\n' },
    { path: 'characters/jiangzhao.json', kind: { type: 'add' }, diff: '{"id":"jiangzhao","name":"江照"}\n' },
  ]);
  assert.equal(notifications.at(-1).novelId, novel.id);
  assert.deepEqual(notifications.at(-1).committedResources.map(resource => [resource.resourceRef, resource.mode]), [['chapter:chapter-001.md', 'create'], ['character:jiangzhao', 'create']]);
  assert.equal(service.activeRuns.has(active.runId), true, 'the model turn is still running');
  const result = await getToolByName('read_novel_resource').handler({ resourceRef: 'chapter:chapter-001.md', limit: 3 }, { novel, novelDir: novel.dir });
  assert.equal(result.structuredContent.chineseCharacterCount, 5, 'count covers the whole resource, not just the page');
  assert.equal(result.structuredContent.content, '她');
  assert.equal((await readResource(entry, 'character:jiangzhao')).content.includes('江照'), true);

  const nodesPath = path.join(workspace.root, 'outlines/nodes.json');
  const source = await fs.readFile(nodesPath, 'utf8');
  const edited = JSON.parse(source);
  edited.nodes[0].title = '批准后的节点';
  const compact = JSON.stringify(edited);
  await fs.writeFile(nodesPath, compact + '\n');
  const nodesDiff = '@@\n-' + source.replace(/\n$/u, '').split('\n').join('\n-') + '\n+' + compact + '\n';
  const master = await novelData.readOutlineMaster(entry.dir);
  await completedPatch('outline-nodes', [{ path: 'outlines/nodes.json', kind: { type: 'update' }, diff: nodesDiff }], async () => {
    assert.deepEqual(await novelData.readOutlineNodes(entry.dir), JSON.parse(source));
  });
  assert.deepEqual(await novelData.readOutlineNodes(entry.dir), edited);
  const formal = await readResource(entry, 'outline:nodes');
  assert.equal(notifications.at(-1).committedResources[0].newHash, formal.sourceHash);
  assert.equal(await novelData.readOutlineMaster(entry.dir), master);

  const character = JSON.parse((await readResource(entry, 'character:lin')).content);
  character.relationships.su = '互相信任，但林岚尚未说出旧案真相。';
  const memory = JSON.parse((await readResource(entry, 'character-memory:lin')).content);
  memory.lastUpdatedChapterRef = 'chapter-001.md';
  memory.factsKnown.push({ id: 'fact-old-case', summary: '苏绾知道旧案的部分线索。', confidence: 'certain' });
  memory.relationshipDeltas.push({ id: 'rel-su', targetCharacterId: 'su', delta: '从试探转为合作', evidence: '共同脱险' });
  const relationshipChanges = [];
  for (const [relativePath, value] of [['characters/lin.json', character], ['character-memories/lin.json', memory]]) {
    const mirrorPath = path.join(workspace.root, relativePath);
    const before = await fs.readFile(mirrorPath, 'utf8');
    const after = `${JSON.stringify(value, null, 2)}\n`;
    await fs.writeFile(mirrorPath, after);
    const lines = text => text.replace(/\n$/u, '').split('\n');
    relationshipChanges.push({ path: relativePath, kind: { type: 'update' }, diff: `@@\n${lines(before).map(line => `-${line}`).join('\n')}\n${lines(after).map(line => `+${line}`).join('\n')}\n` });
  }
  await completedPatch('character-relationship-memory', relationshipChanges, async () => {
    assert.deepEqual((await novelData.readCharacter(novel.dir, 'lin')).relationships, {}, 'formal relationships stay unchanged before approval');
    assert.deepEqual((await novelData.readCharacterMemory(novel.dir, 'lin')).factsKnown, [], 'formal memory stays unchanged before approval');
  });
  assert.equal((await novelData.readCharacter(novel.dir, 'lin')).relationships.su, '互相信任，但林岚尚未说出旧案真相。');
  const savedMemory = await novelData.readCharacterMemory(novel.dir, 'lin');
  assert.equal(savedMemory.lastUpdatedChapterRef, 'chapter-001.md');
  assert.equal(savedMemory.factsKnown.find(item => item.id === 'fact-old-case')?.summary, '苏绾知道旧案的部分线索。');
  assert.equal(savedMemory.relationshipDeltas.find(item => item.id === 'rel-su')?.delta, '从试探转为合作');

  const review = service.runOneShot.bind(service);
  let reviewText;
  service.runOneShot = args => { reviewText = args.text; return review(args); };
  for (const name of ['首轮改名', '第二轮改名']) {
    const formal = await readResource(entry, 'asset:a');
    const file = path.join(workspace.root, 'assets/a.json');
    const mirror = await fs.readFile(file, 'utf8');
    const partial = JSON.stringify({ id: 'a', name });
    await fs.writeFile(file, partial + '\n');
    const diff = '@@\n-' + mirror.replace(/\n$/u, '').split('\n').join('\n-') + '\n+' + partial + '\n';
    reviewText = '';
    const changes = [{ path: 'assets/a.json', kind: { type: 'update' }, diff }];
    if (name === '首轮改名') {
      await fs.writeFile(path.join(workspace.root, 'chapters/chapter-002.md'), '同批章节。\n');
      changes.push({ path: 'chapters/chapter-002.md', kind: { type: 'add' }, diff: '同批章节。\n' });
    }
    await completedPatch(name, changes, async () => {
      assert.equal((await readResource(entry, 'asset:a')).sourceHash, formal.sourceHash);
      const view = JSON.parse(reviewText.split('\n').find(line => line.startsWith('{"protocolVersion":')));
      const reviewed = view.sources.find(source => source.resourceRef === 'asset:a');
      const after = reviewed.lines.map(line => line.text).join('\n');
      assert.equal(after, JSON.stringify({ ...JSON.parse(formal.content), name }, null, 2));
      const request = notifications.findLast(event => event.type === 'confirmation_requested');
      assert.deepEqual(request.arguments.preview, [{ resourceRef: 'asset:a', mode: 'replace', before: formal.content, after }]);
      assert.deepEqual(request.arguments.nativeChanges.map(item => item.diff), changes.map(item => item.diff));
      const pending = service.pendingConfirmations.get(request.confirmationId);
      assert.equal(pending.evidence[0].afterContent, partial + '\n');
      assert.equal(pending.fingerprint, require('../src/main/codex-runtime/nativeChangePolicy').nativeChangeFingerprint(request.arguments.nativeChanges));
    });
    const saved = await readResource(entry, 'asset:a');
    assert.deepEqual(JSON.parse(saved.content), { ...JSON.parse(formal.content), name });
    assert.equal(notifications.at(-1).committedResources.find(change => change.resourceRef === 'asset:a').newHash, saved.sourceHash);
  }

  delete require.cache[require.resolve('../src/main/store/novelData')];
  const coldStore = require('../src/main/store/novelData');
  assert.equal((await coldStore.readCharacter(novel.dir, 'lin')).relationships.su, '互相信任，但林岚尚未说出旧案真相。');
  const coldMemory = await coldStore.readCharacterMemory(novel.dir, 'lin');
  assert.equal(coldMemory.lastUpdatedChapterRef, 'chapter-001.md');
  assert.equal(coldMemory.factsKnown.find(item => item.id === 'fact-old-case')?.confidence, 'certain');
  assert.equal(coldMemory.relationshipDeltas.find(item => item.id === 'rel-su')?.targetCharacterId, 'su');

  // Canonicalized JSON and successive patches must not be resubmitted as
  // stale creates. The next approved patch can update the same chapter.
  await fs.writeFile(chapterPath, '她走进雨里，关上门。\n');
  await completedPatch('patch-2', [{ path: 'chapters/chapter-001.md', kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-她走进雨里。\n+她走进雨里，关上门。\n' }]);
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '她走进雨里，关上门。\n');
  await fs.unlink(chapterPath);
  await completedPatch('approved-delete', [{ path: 'chapters/chapter-001.md', kind: { type: 'delete' }, diff: '她走进雨里，关上门。\n' }]);
  assert.equal(notifications.at(-1).committedResources[0].mode, 'delete');
  await assert.rejects(() => readResource(entry, 'chapter:chapter-001.md'), /ENOENT|不存在/u, 'an approved delete must reach the store without asking for a second confirmation');
  await fs.writeFile(chapterPath, '她走进雨里，关上门。\n');
  await completedPatch('approved-recreate', [{ path: 'chapters/chapter-001.md', kind: { type: 'add' }, diff: '她走进雨里，关上门。\n' }]);
  await service._onNotification({ method: 'turn/completed', params: { threadId: 'thread', turnId: 'turn', turn: { status: 'interrupted' } } });
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '她走进雨里，关上门。\n', 'stopping later reasoning preserves approved completed patches');
  assert.equal(service.activeRuns.size, 0);
  console.log('native-patch-read-after-write: ok');
}

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-patch-read-after-write-'));
  try { await run(tmp); }
  finally { await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
