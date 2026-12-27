'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const tempRoot = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'mana-import-events-'));
process.env.MANA_USER_DATA_ROOT = tempRoot;
const assert = require('node:assert/strict');
const { ImportSagaService } = require('../src/main/import/importSaga');
const { publishCompletedImport, resourceRef } = require('../src/main/events/importCompletion');
const events = require('../src/main/events/clientEvents');

async function realMerge(received) {
  const staging = require('../src/main/import/stagingProject');
  const merge = require('../src/main/import/mergeEngine');
  const novels = require('../src/main/store/novels');
  const { entityFileName } = require('../src/main/store/entityIdentity');
  const root = process.env.MANA_USER_DATA_ROOT;
  const target = await novels.createNovel({ title: '合并测试', dir: path.join(root, 'project') });
  const stage = await staging.createStagingProject({ chapters: [{ title: '章节', content: '正文不应出现在通知里' }], metadata: { title: '候选' } });
  const dir = path.join(root, 'import-staging', stage.importId);
  const write = async (base, relative, object) => {
    const file = path.join(base, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(object));
  };
  await write(target.dir, 'characters/old.json', { id: 'original', name: '旧名' });
  await write(dir, 'characters/new.MEMORY.json', { id: 'new.MEMORY', name: '保留名角色' });
  await write(dir, 'characters/private.MeMoRy.json', { characterId: 'private', factsKnown: [{ summary: '不要作为角色' }] });
  await write(dir, 'characters/a.json', { id: 'original', name: '新名' });
  await write(dir, 'characters/b.json', { id: 'book:person', name: '特殊角色' });
  await write(dir, 'assets/items/key_one.json', { id: 'key:one', name: '钥匙' });
  await write(dir, 'assets/assets.json', { assets: [{ id: 'key:one' }], storage: 'items' });
  const session = await merge.createMergeSession(dir, target.id, target.dir);
  const [a, b] = session.items.filter(item => item.type === 'character');
  a.identityCandidates[0].card.name = '仅供展示';
  a.identityBaselines['characters/old.json'].before = '仅供展示';
  assert.equal(b.identityCandidates[0].card.name, '旧名');
  assert.equal(JSON.parse(b.identityBaselines['characters/old.json'].before).name, '旧名');
  for (const item of session.items) await merge.resolveConflict(session.sessionId, item.id, 'left');
  received.length = 0;
  const receipt = await merge.finalizeMerge(session.sessionId);
  const service = new ImportSagaService();
  const run = await service.get(stage.importId);
  const encoded = 'characters/' + entityFileName('book:person');
  const refs = received[0].payload.committedResources.map(item => item.resourceRef).sort();
  assert.deepEqual(refs, ['asset:key:one', 'chapter:chapter-001.md', 'character:book:person', 'character:new.MEMORY', 'character:original']);
  assert.ok(receipt.resources.some(item => item.path === encoded));
  assert.ok(receipt.resources.some(item => item.path === 'characters/old.json'));
  const messages = received.map(event => event.payload);
  assert.ok(!JSON.stringify(messages).includes(root));
  assert.doesNotMatch(JSON.stringify(messages), /正文不应出现在通知里|特殊角色|新名|钥匙/);
  const read = async relative => JSON.parse(await fs.readFile(path.join(target.dir, relative), 'utf8'));
  assert.equal((await read('characters/' + require('../src/main/store/entityIdentity').characterFileName('new.MEMORY'))).id, 'new.MEMORY');
  assert.equal((await read(encoded)).id, 'book:person');
  assert.equal((await read('characters/old.json')).name, '新名');
  assert.equal((await read('assets/items/key_one.json')).id, 'key:one');

  await write(target.dir, 'characters/old.json', { id: 'later', name: '用户后续修改' });
  await fs.unlink(path.join(target.dir, encoded));
  received.length = 0;
  await service.resume(run.runId);
  assert.deepEqual(received.map(event => event.payload), messages);
  assert.equal((await read('characters/old.json')).id, 'later');
  await assert.rejects(read(encoded), { code: 'ENOENT' });
}

async function characterTargets() {
  const staging = require('../src/main/import/stagingProject');
  const merge = require('../src/main/import/mergeEngine');
  const novels = require('../src/main/store/novels');
  const target = await novels.createNovel({ title: '错名文件', dir: path.join(tempRoot, 'target') });
  const stage = await staging.createStagingProject({ chapters: [{ title: '章节', content: '临时正文' }], metadata: { title: '候选' } });
  const dir = path.join(tempRoot, 'import-staging', stage.importId);
  const other = path.join(target.dir, 'characters/a.json');
  const original = JSON.stringify({ id: 'b', name: '小乙', bio: '乙的旧传' });
  await fs.writeFile(other, original);
  await fs.writeFile(path.join(dir, 'characters/imported.json'), JSON.stringify({ id: 'a', name: '小甲', bio: '甲的新传' }));
  await assert.rejects(merge.createMergeSession(dir, target.id, target.dir), { code: 'resource_name_conflict' });
  assert.equal(await fs.readFile(other, 'utf8'), original);

  // Legacy name determines the ID. The author's filename does not.
  const left = path.join(target.dir, 'characters/left.json');
  await fs.writeFile(left, JSON.stringify({ name: 'a', custom: '保留' }));
  const session = await merge.createMergeSession(dir, target.id, target.dir);
  const character = session.items.find(item => item.type === 'character');
  assert.equal(character.relative, 'characters/left.json');
  assert.equal(character.identityTarget, 'a');
  for (const item of session.items) await merge.resolveConflict(session.sessionId, item.id, 'left');

  // Simulate an old unresolved session that chose the occupied basename.
  const material = await merge.getMergeSession(session.sessionId);
  const wrong = material.items.find(item => item.id === character.id);
  Object.assign(wrong, wrong.identityBaselines['characters/a.json'], { identityTarget: null, independentCharacterId: 'a' });
  await require('../src/main/import/mergeSessions').saveMaterial(material);
  await assert.rejects(merge.finalizeMerge(session.sessionId), { code: 'stale_import_review' });
  assert.equal(await fs.readFile(other, 'utf8'), original);
  assert.equal(JSON.parse(await fs.readFile(left)).custom, '保留');
  const reopened = await merge.getMergeSession(session.sessionId);
  assert.equal(reopened.items.find(item => item.id === character.id).status, 'pending');
  await assert.rejects(merge.resolveConflict(session.sessionId, character.id, 'left', { matchCharacterId: null }), { code: 'resource_name_conflict' });
  await merge.resolveConflict(session.sessionId, character.id, 'left', { matchCharacterId: 'a' });
  await merge.finalizeMerge(session.sessionId);
  assert.equal(await fs.readFile(other, 'utf8'), original);
  const saved = JSON.parse(await fs.readFile(left));
  assert.equal(saved.id, 'a');
  assert.equal(saved.bio, '甲的新传');
  assert.deepEqual(saved, JSON.parse(character.leftContent));
}

function checkpointCases(received) {
  const { digest } = require('../src/main/import/resourcePlan');
  const change = (relative, before, after) => ({ relative, before, beforeHash: digest(before), after });
  const changes = [
    change('characters/hero.MeMoRy.json', '{"id":"hero.MeMoRy"}', null),
    change('characters/foo.memory.json', null, '{"characterId":"foo"}'),
    change('characters/old.json', '{"id":"book:deleted"}', null),
    change('assets/assets.json', null, '{"assets":[{"id":"old"}]}'),
    change('assets/items/unknown.json', null, '{"id":"../private"}'),
    change('characters/plain.json', null, '{"id":"plain"}'),
  ];
  const receipt = { planId: 'plan', resources: changes.map(c => ({
    path: c.relative, beforeHash: c.beforeHash, afterHash: digest(c.after),
  })) };
  const replay = (items, id = receipt.planId) => {
    received.length = 0;
    publishCompletedImport({ state: 'completed', targetNovelId: 'book', checkpoints: [{ mergeReceipt: receipt }],
      commitDecision: { plan: { id, changes: items } } });
    return received[0].payload.committedResources;
  };
  const result = replay(changes);
  assert.deepEqual(result.map(item => item.resourceRef), ['character:hero.MeMoRy', 'character:book:deleted', 'asset:assets', 'character:plain']);
  assert.equal(result[0].mode, 'delete');
  const wrong = structuredClone(changes);
  wrong[0].before = '{}';
  wrong[2].before = '{"id":"wrong"}';
  wrong[5].after = '{"id":"wrong"}';
  const fallback = ['character:old', 'asset:assets', 'character:plain'];
  assert.deepEqual(replay(wrong).map(item => item.resourceRef), fallback);
  assert.deepEqual(replay(changes, 'another').map(item => item.resourceRef), fallback);
}

(async () => {
  const received = [], off = events.subscribe(event => received.push(event));
  const receipt = { resources: [{path:'characters/c.json',beforeHash:'a',afterHash:'b',changed:true}, {path:'world/meta.json',beforeHash:'w',afterHash:'v',changed:true}, {path:'timeline/events.jsonl',beforeHash:'t',afterHash:'u',changed:true}, {path:'chapters/chapter-001.md',beforeHash:'c',afterHash:'d',changed:true}, {path:'.mana/analysis-source.txt',beforeHash:'missing',afterHash:'s',changed:true}, {path:'style/memory.md',beforeHash:'same',afterHash:'same',changed:false}] };
  const run = {runId:'import-run-event',state:'completed',targetNovelId:'novel-one',result:{id:'novel-one',receipt}};
  try {
    publishCompletedImport({...run,state:'failed'}); assert.equal(received.length,0);
    publishCompletedImport(run);
    assert.equal(received[0].channel,'mana:codex:event'); assert.equal(received[0].payload.novelId,'novel-one');
    assert.deepEqual(received[0].payload.committedResources.map(r=>r.resourceRef),['character:c','world:lore','timeline:all','chapter:chapter-001.md']);
    assert.equal(received[1].channel,'mana:chapter:changed');
    assert.equal(resourceRef('outlines/main.md'),'outline:master');
    const service = new ImportSagaService(); service._writable = async () => run;
    received.length=0; assert.equal(await service.resume(run.runId),run); assert.equal(received[0].payload.novelId,'novel-one');
    received.length=0; assert.equal(await service.finalize(run.runId),run); assert.equal(received[0].payload.novelId,'novel-one');
    console.log('TEST_PASS durable completed receipts project same resources after finalize or checkpoint resume without writes');
    const draftSource = require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/components/DataTabContent.jsx'),'utf8');
    assert.ok(draftSource.includes('if (editing || editingCharacter)')); assert.ok(draftSource.includes('setExternalChange(true)'));
    checkpointCases(received);
    console.log('TEST_PASS checkpoint identities, deletion, legacy asset catalog and mismatched plans');
    await realMerge(received);
    console.log('TEST_PASS merge and resume preserve character and asset identities after disk changes');
    await characterTargets();
    console.log('TEST_PASS merge refuses occupied destinations and binds legacy identity to the reviewed path');
    console.log('TEST_SUMMARY 4/4 passed, 0 failed');
  } finally { off(); await fs.rm(tempRoot, { recursive: true, force: true }); }
})().catch(error=>{console.error(error);process.exitCode=1;});
