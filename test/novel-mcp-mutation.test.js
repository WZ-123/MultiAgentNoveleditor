'use strict';

const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mana-mcp-mutation-'));
  process.env.MANA_USER_DATA_ROOT = path.join(tmp, 'user-data');
  const novels = require('../src/main/store/novels');
  const novelData = require('../src/main/store/novelData');
  const { readJson, writeJson } = require('../src/main/store/jsonStore');
  const { hash } = require('../src/main/codex-runtime/contracts');
  const { listResourceDescriptors, readResource, writeResource } = require('../src/main/mcp/novelResources');
  const { syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  const { prepareChanges, applyPrepared, recoverIncompleteTransactions } = require('../src/main/mcp/mutationService');

  const novel = await novels.createNovel({ title: '事务测试', dir: path.join(tmp, 'novel') });
  const entry = { id: novel.id, dir: novel.dir };
  await novelData.writeChapterWithMeta(entry.dir, 'chapter-001.md', '她停在门外。', {}, { baseContent: '' });
  await novelData.writeStyleMemory(entry.dir, '短句，克制。');

  const chapter = await readResource(entry, 'chapter:chapter-001.md');
  const style = await readResource(entry, 'style:memory');
  const committed = await applyPrepared(entry, await prepareChanges(entry, {
    reason: '同步修订正文与文风记忆',
    changes: [
      { resourceRef: 'chapter:chapter-001.md', baseHash: chapter.sourceHash, mode: 'replace', content: '她在门外等了一会。' },
      { resourceRef: 'style:memory', baseHash: style.sourceHash, mode: 'replace', content: '短句，克制，少用解释。' },
    ],
  }));
  assert.equal(committed.status, 'committed');
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '她在门外等了一会。');

  const created = await applyPrepared(entry, await prepareChanges(entry, {
    reason: '创建不存在的角色资源',
    changes: [{ resourceRef: 'character:new-character', baseHash: hash('model-cannot-read-absent-hash'), mode: 'create', content: { id: 'new-character', name: '新角色' } }],
  }));
  assert.equal(created.status, 'committed', 'create must use atomic absence checks instead of requiring an unknowable missing-resource hash');
  assert.equal(JSON.parse((await readResource(entry, 'character:new-character')).content).name, '新角色');
  await assert.rejects(() => prepareChanges(entry, {
    reason: '重复创建必须被阻止',
    changes: [{ resourceRef: 'character:new-character', mode: 'create', content: { id: 'new-character', name: '覆盖' } }],
  }), /cannot create|create/u);

  // A lookup alias can equal a deleted card's ID. Only the exact ID owns
  // approvals, version checks, offline receipts and recovery writes.
  const a = { id: 'a', name: '甲', aliases: ['小甲'] };
  const b = { id: 'b', name: '乙', aliases: ['a'] };
  await novelData.writeCharacter(entry.dir, a);
  await novelData.writeCharacter(entry.dir, b);
  await novelData.writeCharacterMemory(entry.dir, { characterId: a.id });
  const first = await readResource(entry, 'character:a');
  const second = await readResource(entry, 'character:b');
  const memory = await readResource(entry, 'character-memory:a');
  const prepare = change => prepareChanges(entry, { reason: '角色身份', changes: [change] });
  const remove = { resourceRef: first.resourceRef, mode: 'delete', baseHash: first.sourceHash };
  assert.equal((await novelData.readCharacter(entry.dir, '小甲')).id, 'a');
  const readTool = require('../src/main/mcp/tools').getToolByName('read_novel_resource');
  for (const resourceRef of ['character:小甲', 'character:甲', 'character:A']) {
    const result = await readTool.handler({ resourceRef }, { novel: entry, novelDir: entry.dir });
    assert.equal(result.structuredContent.exists, false);
    assert.equal(result.structuredContent.hash, undefined);
    await assert.rejects(readResource(entry, resourceRef), { code: 'context_incomplete' });
    await assert.rejects(prepare({ ...remove, resourceRef }));
  }
  for (const [target, key, field] of [[first, 'character', 'id'], [memory, 'character-memory', 'characterId']]) {
    const { resourceRef, sourceHash: baseHash } = target;
    for (const alias of [key + ': a', key + ':a ', key + ':.', key + ':a\tb']) {
      await assert.rejects(readResource(entry, alias), { code: 'tool_scope_denied' });
      await assert.rejects(writeResource(entry, alias, target.content), { code: 'tool_scope_denied' });
    }
    for (const id of ['b', ' a', 'a ', '', null]) {
      const content = { ...JSON.parse(target.content), [field]: id, name: '不能改到乙' };
      await assert.rejects(prepare({ resourceRef, mode: 'replace', baseHash, content }));
      await assert.rejects(writeResource(entry, resourceRef, JSON.stringify(content)));
    }
    await assert.rejects(writeResource(entry, resourceRef, { name: 'a' }));
    const omitted = await prepare({ resourceRef, mode: 'replace', baseHash, content: { name: 'a' } });
    assert.equal(JSON.parse(omitted.preview[0].after)[field], 'a');
    assert.deepEqual(await readResource(entry, resourceRef), target);
  }
  await assert.rejects(prepare({ resourceRef: first.resourceRef, mode: 'replace', baseHash: first.sourceHash, content: { name: '乙' } }));
  assert.deepEqual(await readResource(entry, second.resourceRef), second);
  await applyPrepared(entry, await prepare(remove));
  assert.equal((await novelData.readCharacter(entry.dir, 'a')).id, 'b');
  await assert.rejects(readResource(entry, first.resourceRef), { code: 'context_incomplete' });
  assert.deepEqual(await readResource(entry, memory.resourceRef), memory);
  await applyPrepared(entry, await prepare({ resourceRef: first.resourceRef, mode: 'create', content: a }));
  const offline = await require('../src/main/store/offlineLog').appendEntry({ novelId: entry.id, type: 'character', change: remove });
  const { syncEntry } = require('../src/main/sync/offlineSync');
  const receipt = await syncEntry(entry.id, offline.id);
  assert.equal(receipt.afterHash, hash(null));
  assert.deepEqual(await syncEntry(entry.id, offline.id), receipt);
  await assert.rejects(readResource(entry, first.resourceRef), { code: 'context_incomplete' });
  assert.deepEqual(await readResource(entry, second.resourceRef), second);
  const special = '阿 甲:旧名';
  await writeJson(path.join(entry.dir, 'characters', 'legacy-card.json'), { id: special, name: '历史角色' });
  assert.equal(JSON.parse((await readResource(entry, 'character:' + special)).content).id, special);
  await assert.rejects(readResource(entry, 'character:legacy-card'), { code: 'context_incomplete' });

  await novelData.writeChapterWithMeta(entry.dir, 'chapter-empty.md', '', {}, { baseContent: '' });
  const adoptedPlaceholder = await applyPrepared(entry, await prepareChanges(entry, {
    reason: '首次填充编辑器创建的空章节占位',
    changes: [{ resourceRef: 'chapter:chapter-empty.md', mode: 'create', content: '第一章正文。' }],
  }));
  assert.equal(adoptedPlaceholder.status, 'committed');
  assert.equal((await readResource(entry, 'chapter:chapter-empty.md')).content, '第一章正文。');
  await assert.rejects(() => prepareChanges(entry, {
    reason: '非空章节不能再次 create',
    changes: [{ resourceRef: 'chapter:chapter-empty.md', mode: 'create', content: '覆盖正文。' }],
  }), /cannot create|create/u);

  const outlineChapter = await applyPrepared(entry, await prepareChanges(entry, {
    reason: '创建可独立寻址的层级章大纲',
    changes: [{ resourceRef: 'outline:chapter:1:2:3', mode: 'create', content: '# 第3章：回声\n\n- 目标：确认独立资源写入。\n' }],
  }));
  assert.equal(outlineChapter.status, 'committed');
  assert.match((await readResource(entry, 'outline:chapter:1:2:3')).content, /独立资源写入/u);
  assert.equal(await novelData.readOutlineChapter(entry.dir, 1, 2, 3), '# 第3章：回声\n\n- 目标：确认独立资源写入。\n');

  // An explicitly requested replacement can repair bad rows, never adopt a linked file.
  const otherBook = await novels.createNovel({ title: '独立时间线', dir: path.join(tmp, 'timeline-source') });
  const otherFile = path.join(otherBook.dir, 'timeline/events.jsonl');
  const timelineFile = path.join(entry.dir, 'timeline/events.jsonl');
  const sourceRows = Buffer.from('{"id":0,"event":"另一部书"}\n');
  await fsp.writeFile(otherFile, sourceRows);
  for (const link of [fsp.symlink, fsp.link]) {
    await link(otherFile, timelineFile);
    try {
      for (const operation of [
        () => novelData.listTimeline(entry.dir),
        () => novelData.readTimelineStrict(entry.dir),
        () => readResource(entry, 'timeline:all'),
        () => readResource(entry, 'timeline:event:0'),
        () => novelData.appendTimelineEvent(entry.dir, { id: 'new', event: '新增' }),
        () => novelData.appendTimelineEvent(entry.dir, { event: '自动编号' }),
        () => novelData.updateTimelineEvent(entry.dir, 0, { title: '修改' }),
        () => novelData.replaceTimelineEvent(entry.dir, '0', null),
        () => novelData.replaceTimeline(entry.dir, []),
        () => novelData.dedupeTimeline(entry.dir),
        () => novelData.syncTimelineEventsForChapter(entry.dir, 'chapter-001.md', []),
      ]) await assert.rejects(operation, { code: 'invalid_resource_name' }, link.name + ' ' + operation);
      assert.deepEqual(await fsp.readFile(otherFile), sourceRows);
      assert.equal((await fsp.stat(timelineFile)).ino, (await fsp.stat(otherFile)).ino);
    } finally {
      await fsp.unlink(timelineFile);
    }
  }
  assert.deepEqual(await novelData.readTimelineStrict(entry.dir), []);

  const timelineEvent = await applyPrepared(entry, await prepareChanges(entry, {
    reason: '创建可独立寻址的时间线事件',
    changes: [{ resourceRef: 'timeline:event:black-tide-01', mode: 'create', content: { id: 'black-tide-01', when: '第1章', description: '黑潮抵达外港', chapterRef: 'chapter-001.md' } }],
  }));
  assert.equal(timelineEvent.status, 'committed');
  assert.match((await readResource(entry, 'timeline:event:black-tide-01')).content, /黑潮抵达外港/u);

  // Legacy numeric IDs share their text reference, and must keep their on-disk type.
  const neighbor = { id: 'other', event: '邻近旧记录', extra: { source: 7 } };
  await fsp.writeFile(timelineFile, [neighbor, { id: 0, event: '旧零号记录' }].map(row => JSON.stringify(row)).join('\n') + '\n');
  const zeroRef = 'timeline:event:0';
  assert((await listResourceDescriptors(entry, { kinds: ['timeline'] })).some(row => row.resourceRef === zeroRef));
  assert.equal((await novelData.listTimeline(entry.dir, { validateRecords: true }))[1].id, 0);
  for (const id of [0, '0']) {
    assert.equal((await novelData.readTimelineEvent(entry.dir, id)).id, 0);
    await assert.rejects(novelData.appendTimelineEvent(entry.dir, { id }), /already exists/);
    assert.equal((await novelData.updateTimelineEvent(entry.dir, id, { description: '已修改' })).id, 0);
    const resource = await readResource(entry, zeroRef);
    const preparedZero = await prepareChanges(entry, {
      reason: '修订零号记录', changes: [{ resourceRef: zeroRef, baseHash: resource.sourceHash, mode: 'replace', content: { id, description: '保留数字身份' } }],
    });
    assert.equal(JSON.parse(preparedZero.preview[0].after).id, 0);
    const receipt = await applyPrepared(entry, preparedZero);
    const saved = await readResource(entry, zeroRef);
    assert.equal(JSON.parse(saved.content).id, 0);
    assert.equal(receipt.resources[0].afterHash, saved.sourceHash);
    assert.equal((await fsp.readFile(timelineFile, 'utf8')).split('\n')[0], JSON.stringify(neighbor));
  }
  const empty = await novelData.appendTimelineEvent(entry.dir, { id: '', description: '自动编号' });
  const missing = await novelData.appendTimelineEvent(entry.dir, { description: '缺少编号' });
  assert.match(empty.id, /^evt/u);
  assert.match(missing.id, /^evt/u);
  assert.notEqual(empty.id, missing.id);
  const createdZero = await novelData.replaceTimeline(entry.dir, [{ id: 0, event: '重放零号' }, { id: '', title: '旧事件' }, { title: '未分配身份的旧事件' }]);
  assert.equal(createdZero[0].id, 0);
  assert.equal((await novelData.readTimelineEvent(entry.dir, '0')).id, 0);
  assert.equal(await novelData.readTimelineEvent(entry.dir, ''), null);
  assert.equal(await novelData.readTimelineEvent(entry.dir), null);
  await assert.rejects(novelData.updateTimelineEvent(entry.dir, '', {}), /id required/);
  await assert.rejects(novelData.updateTimelineEvent(entry.dir, undefined, {}), /id required/);
  await fsp.writeFile(timelineFile, [{ id: 0, description: '旧版' }, { id: '0', description: '新版' }].map(row => JSON.stringify(row)).join('\n') + '\n');
  const deduped = await novelData.dedupeTimeline(entry.dir);
  assert.deepEqual(deduped.removedIds, [0]);
  assert.deepEqual(deduped.deduped.map(row => row.id), ['0']);

  const assertTimelineCorrupt = (error) => {
    assert.equal(error?.code, 'timeline_corrupt');
    assert.equal(error?.line, 3);
    return true;
  };
  const zero = { id: 0, event: '数字零号', legacy: { retain: true } };
  const anonymous = { event: '无编号邻居', unknown: { retain: 7 } };
  const one = { id: 1, event: '一号', extra: '保留' };
  const corruptOriginal = `${JSON.stringify(zero)}\n\n{broken\n${JSON.stringify(anonymous)}\n${JSON.stringify(one)}\n`;
  await fsp.writeFile(timelineFile, corruptOriginal);
  const forbiddenMutations = [
    () => novelData.updateTimelineEvent(entry.dir, 1, { event: '不应写入' }),
    () => novelData.replaceTimelineEvent(entry.dir, 1, { id: 1, event: '不应替换' }),
    () => novelData.replaceTimelineEvent(entry.dir, 'new-event', { id: 'new-event', event: '不能授权创建' }),
    () => novelData.replaceTimelineEvent(entry.dir, 1, null),
    () => novelData.dedupeTimeline(entry.dir),
    () => novelData.syncTimelineEventsForChapter(entry.dir, 'chapter-001.md', []),
  ];
  for (const mutation of forbiddenMutations) {
    await assert.rejects(mutation, assertTimelineCorrupt);
    assert.equal(await fsp.readFile(timelineFile, 'utf8'), corruptOriginal);
  }
  await assert.rejects(readResource(entry, 'timeline:all'), assertTimelineCorrupt);
  const missingEventPreview = await prepareChanges(entry, {
    reason: '缺失目标可以预览但不能应用损坏基线',
    changes: [{ resourceRef: 'timeline:event:another-new-event', mode: 'create', content: { id: 'another-new-event', event: '不应创建' } }],
  });
  await assert.rejects(() => applyPrepared(entry, missingEventPreview), assertTimelineCorrupt);
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), corruptOriginal);
  await assert.rejects(prepareChanges(entry, {
    reason: '损坏全量基线不能授权创建',
    changes: [{ resourceRef: 'timeline:all', mode: 'create', content: [zero] }],
  }), assertTimelineCorrupt);
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), corruptOriginal);

  // Full native mirrors omit only the corrupt whole-timeline resource. Other
  // owned resources remain readable and editable.
  const workspace = await syncNativeNovelWorkspace(entry, path.join(tmp, 'native-workspaces'));
  assert.equal(workspace.snapshots.has('timeline:all'), false);
  const chapterMirror = workspace.snapshots.get('chapter:chapter-001.md');
  assert(chapterMirror);
  assert.equal(await fsp.readFile(path.join(workspace.root, chapterMirror.relativePath), 'utf8'), chapterMirror.content);
  await novelData.writeChapterWithMeta(entry.dir, 'chapter-001.md', '时间线损坏时仍可编辑章节。', {}, { baseContent: chapterMirror.content });
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '时间线损坏时仍可编辑章节。');

  const invalidUtf8Original = Buffer.concat([
    Buffer.from('{"id":0,"title":"ok"}\r\n\r\n{"id":"z","title":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  await fsp.writeFile(timelineFile, invalidUtf8Original);
  await assert.rejects(novelData.updateTimelineEvent(entry.dir, 0, { title: '不应写入' }), assertTimelineCorrupt);
  assert.deepEqual(await fsp.readFile(timelineFile), invalidUtf8Original);
  await assert.rejects(readResource(entry, 'timeline:all'), assertTimelineCorrupt);
  const binaryAppend = await novelData.appendTimelineEvent(entry.dir, { id: 'binary-append', event: '保留原始字节' });
  assert.deepEqual(await fsp.readFile(timelineFile), Buffer.concat([
    invalidUtf8Original,
    Buffer.from(`\n${JSON.stringify(binaryAppend)}\n`),
  ]));

  const replacementCharacter = String.fromCodePoint(0xfffd);
  const goodReplacementRecord = { id: 'z', title: replacementCharacter };
  await fsp.writeFile(timelineFile, `${JSON.stringify({ id: 0, title: 'ok' })}\r\n\r\n${JSON.stringify(goodReplacementRecord)}`);
  const editedReplacement = await novelData.updateTimelineEvent(entry.dir, 0, { title: '可编辑' });
  assert.equal(editedReplacement.title, '可编辑');
  assert((await fsp.readFile(timelineFile)).includes(Buffer.from('可编辑')));
  const goodReplacementRows = await novelData.listTimeline(entry.dir);
  assert.equal(goodReplacementRows.find(row => row.id === 'z').title, replacementCharacter);

  // An explicit complete replacement is intentionally allowed to replace the
  // corrupt file, without turning corrupt baselines into missing files.
  await fsp.writeFile(timelineFile, corruptOriginal);
  const replacement = await novelData.replaceTimeline(entry.dir, [zero, anonymous, one]);
  assert.equal(replacement.length, 3);
  assert.equal(replacement[0].id, 0);
  assert.equal((await novelData.listTimeline(entry.dir)).length, 3);

  // Structural reads accept no-ID objects and targeted rewrites preserve
  // unrelated legacy records and their order.
  await fsp.writeFile(timelineFile, `${JSON.stringify(zero)}\n\n${JSON.stringify(anonymous)}\n${JSON.stringify(one)}\n`);
  assert.equal((await novelData.updateTimelineEvent(entry.dir, 1, { event: '一号已修改' })).id, 1);
  const targetedRows = (await fsp.readFile(timelineFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.deepEqual(targetedRows[0], zero);
  assert.deepEqual(targetedRows[1], anonymous);
  assert.deepEqual(targetedRows.map(row => row.id), [0, undefined, 1]);

  // Appending supplies one missing separator and never rewrites old bytes.
  const appendA = { id: 'append-a', event: '甲' };
  const appendB = { id: 'append-b', event: '乙', legacy: 7 };
  const withoutNewline = `${JSON.stringify(appendA)}\n${JSON.stringify(appendB)}`;
  await fsp.writeFile(timelineFile, withoutNewline);
  const appendC = await novelData.appendTimelineEvent(entry.dir, { id: 'append-c', description: '丙' });
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), `${withoutNewline}\n${JSON.stringify(appendC)}\n`);
  assert.deepEqual((await novelData.listTimeline(entry.dir)).map(row => row.id), ['append-a', 'append-b', 'append-c']);

  const damagedPrefix = `${JSON.stringify(appendA)}\n{broken`;
  await fsp.writeFile(timelineFile, damagedPrefix);
  const appendAfterDamage = await novelData.appendTimelineEvent(entry.dir, { id: 'append-after-damage', description: '追加而不修复' });
  const damagedAppendBytes = `${damagedPrefix}\n${JSON.stringify(appendAfterDamage)}\n`;
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), damagedAppendBytes);
  assert.deepEqual((await novelData.listTimeline(entry.dir)).map(row => row.id), ['append-a', 'append-after-damage']);
  await assert.rejects(novelData.appendTimelineEvent(entry.dir, { id: 'append-a', event: '重复' }), /already exists/);
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), damagedAppendBytes);

  await fsp.rm(timelineFile);
  const firstAppend = await novelData.appendTimelineEvent(entry.dir, { id: 'first-append', description: '缺失文件' });
  assert.equal(await fsp.readFile(timelineFile, 'utf8'), `${JSON.stringify(firstAppend)}\n`);

  const beforeStale = await readResource(entry, 'chapter:chapter-001.md');
  const stalePrepared = await prepareChanges(entry, { reason: '陈旧版本测试', changes: [{ resourceRef: 'chapter:chapter-001.md', baseHash: beforeStale.sourceHash, mode: 'replace', content: '不应写入。' }] });
  await novelData.writeChapterWithMeta(entry.dir, 'chapter-001.md', '用户刚刚修改。', {}, { baseContent: beforeStale.content });
  await assert.rejects(() => applyPrepared(entry, stalePrepared), (error) => error.code === 'stale_hash');
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '用户刚刚修改。');

  const legacyMeta = { id: entry.id, title: novel.title, extension: { untouched: true } };
  await writeResource(entry, 'novel:meta', legacyMeta);
  const metadata = await readResource(entry, 'novel:meta');
  assert.deepEqual(JSON.parse(metadata.content), legacyMeta);
  const mismatched = { ...entry, id: 'another' };
  await assert.rejects(writeResource(mismatched, 'novel:meta', { ...legacyMeta, id: mismatched.id }), { code: 'recovery_required' });
  const initialPlaces = await readResource(entry, 'world:places');
  const meta = JSON.parse(metadata.content);
  const replace = (resource, content) => ({
    resourceRef: resource.resourceRef, baseHash: resource.sourceHash, mode: 'replace', content,
  });
  for (const [resource, invalid] of [
    [metadata, [{ ...meta, id: 'another' }, {}, { id: 1 }, [], null, '{broken']],
    [initialPlaces, ['这不是 JSON', { places: [] }, null, '"地名"']],
  ]) {
    for (const content of invalid) {
      await assert.rejects(prepareChanges(entry, {
        reason: '无效项目资料不能进入事务', changes: [replace(resource, content)],
      }));
      await assert.rejects(writeResource(entry, resource.resourceRef, content));
      assert.deepEqual(await readResource(entry, resource.resourceRef), resource);
    }
  }

  const updated = { ...meta, title: '新标题' };
  const locations = [{ name: '渡口', source: { chapter: 3 } }];
  const jsonPatch = await prepareChanges(entry, {
    reason: '按镜像格式修订项目资料与地点',
    changes: [
      replace(metadata, JSON.stringify(updated, null, 2) + '\n'),
      replace(initialPlaces, JSON.stringify(locations) + '\n'),
    ],
  });
  const savedJson = await applyPrepared(entry, jsonPatch);
  for (const [index, value] of [updated, locations].entries()) {
    const receipt = savedJson.resources[index];
    const saved = await readResource(entry, receipt.resourceRef);
    assert.equal(saved.content, JSON.stringify(value, null, 2));
    assert.equal(jsonPatch.preview[index].after, saved.content);
    assert.equal(receipt.afterHash, saved.sourceHash);
    assert.equal(receipt.afterHash, hash(saved.content));
  }
  assert.equal((await novels.getNovelById(entry.id)).title, novel.title);
  assert.deepEqual(JSON.parse((await readResource(entry, 'novel:meta')).content), updated);

  const rollbackChapter = await readResource(entry, 'chapter:chapter-001.md');
  const places = await readResource(entry, 'world:places');
  const previousOutline = await readResource(entry, 'outline:chapter:1:2:3');
  const rollbackPrepared = await prepareChanges(entry, {
    reason: '检查多资源写入和删除失败后的恢复',
    changes: [
      { resourceRef: previousOutline.resourceRef, mode: 'delete', baseHash: previousOutline.sourceHash },
      { resourceRef: 'chapter:chapter-001.md', baseHash: rollbackChapter.sourceHash, mode: 'replace', content: '事务中间态。' },
      { resourceRef: 'world:places', baseHash: places.sourceHash, mode: 'replace', content: [] },
    ],
  });
  const writeWorld = novelData.writeWorld;
  novelData.writeWorld = async () => {
    await assert.rejects(readResource(entry, previousOutline.resourceRef), { code: 'ENOENT' });
    assert.equal((await readResource(entry, rollbackChapter.resourceRef)).content, '事务中间态。');
    throw new Error('模拟第三项写入失败');
  };
  try {
    await assert.rejects(applyPrepared(entry, rollbackPrepared), /模拟第三项写入失败/);
  } finally {
    novelData.writeWorld = writeWorld;
  }
  assert.deepEqual(await readResource(entry, places.resourceRef), places);
  assert.deepEqual(await readResource(entry, previousOutline.resourceRef), previousOutline);
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, '用户刚刚修改。', 'first resource must roll back');
  const wal = await readJson(path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json'), null);
  assert.equal(wal.blocked, false);
  assert.equal(wal.transactions.at(-1).status, 'rolled_back');

  const crashBefore = (await readResource(entry, 'chapter:chapter-001.md')).content;
  const crashAfter = '崩溃时留下的中间态。';
  await novelData.writeChapterWithMeta(entry.dir, 'chapter-001.md', crashAfter, {}, { baseContent: crashBefore });
  wal.transactions.push({
    transactionId: 'simulated-crash', novelId: entry.id, novelDir: entry.dir, status: 'prepared',
    resources: [{ resourceRef: 'chapter:chapter-001.md', before: crashBefore, beforeHash: hash(crashBefore), afterHash: hash(crashAfter), existed: true }],
  });
  await writeJson(path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json'), wal, { mode: 0o600 });
  await recoverIncompleteTransactions();
  assert.equal((await readResource(entry, 'chapter:chapter-001.md')).content, crashBefore, 'prepared crash transaction must recover before later writes');
  const recoveredWal = await readJson(path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json'), null);
  assert.equal(recoveredWal.transactions.find((item) => item.transactionId === 'simulated-crash').status, 'rolled_back');

  // A nonwritten world dependency is checked again inside the formal transaction.
  await novelData.writeWorld(entry.dir, { lore: '正式事务依赖的原始世界设定。' });
  const raceWorld = await readResource(entry, 'world:lore');
  const racePrepared = await prepareChanges(entry, {
    reason: '验证提交前依赖冲突',
    changes: [{ resourceRef: 'chapter:chapter-race.md', mode: 'create', content: '不能写入。' }],
  });
  racePrepared.dependencies = [{ resourceRef: raceWorld.resourceRef, hash: raceWorld.sourceHash }];
  await novelData.writeWorld(entry.dir, { lore: '最后一刻的用户修改。' });
  await assert.rejects(() => applyPrepared(entry, racePrepared), error => error.code === 'preparation_dependency_changed');
  await assert.rejects(fsp.stat(path.join(entry.dir, 'chapters/chapter-race.md')), error => error.code === 'ENOENT');
  assert.equal((await novelData.readWorld(entry.dir)).lore, '最后一刻的用户修改。');
  // An old or damaged WAL must not restore a different project's identity.
  const walFile = path.join(process.env.MANA_USER_DATA_ROOT, 'mutation-service', 'wal.json');
  const unsafeWal = await readJson(walFile);
  const foreign = JSON.stringify({ ...updated, id: 'another' }, null, 2);
  unsafeWal.transactions.push({
    transactionId: 'foreign-identity', novelId: entry.id, novelDir: entry.dir, status: 'prepared',
    resources: [{ resourceRef: 'novel:meta', before: foreign, beforeHash: hash(foreign), afterHash: savedJson.resources[0].afterHash, existed: true }],
  });
  const wrongCard = JSON.stringify({ ...b, name: '错误日志不可改写乙' });
  unsafeWal.transactions.push({
    transactionId: 'foreign-character', novelId: entry.id, novelDir: entry.dir, status: 'prepared',
    resources: [{ resourceRef: first.resourceRef, before: wrongCard, beforeHash: hash(wrongCard), afterHash: hash(null), existed: true }],
  });
  await writeJson(walFile, unsafeWal);
  await assert.rejects(recoverIncompleteTransactions(), { code: 'recovery_required' });
  assert.equal((await novels.getNovelById(entry.id)).title, novel.title);
  assert.deepEqual(JSON.parse((await readResource(entry, 'novel:meta')).content), updated);
  assert.deepEqual(await readResource(entry, second.resourceRef), second);
  await assert.rejects(readResource(entry, first.resourceRef), { code: 'context_incomplete' });
  const blocked = await readJson(walFile);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.transactions.find(item => item.transactionId === 'foreign-character').status, 'recovery_required');
  console.log('novel-mcp-mutation: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
