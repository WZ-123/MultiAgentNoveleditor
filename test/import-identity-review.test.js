'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const novels = require('../src/main/store/novels');
const data = require('../src/main/store/novelData');
const merge = require('../src/main/import/mergeEngine');
const { ImportSagaService } = require('../src/main/import/importSaga');
const analyzer = { startAnalyses: async () => ({ chunkCount: 1 }), finalizeAnalyses: async () => ({ status: 'complete' }) };
(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-identity-review-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  try {
    const target = await novels.createNovel({ dir: path.join(temp, 'target') });
    await data.writeCharacter(target.dir, { id: 'doctor', name: '王明', role: '医生' });
    const service = new ImportSagaService({ analyzer });
    async function prepare(id, name, extra) {
      const run = await service.start({ parsed: { chapters: [{ content: '正文' }], metadata: {} }, targetNovelId: target.id });
      await service.resume(run.runId); await service.resume(run.runId);
      const current = await service.get(run.runId);
      const staging = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', current.importId);
      await data.writeCharacter(staging, { id, name, role: '渔夫' });
      if (extra) await data.writeCharacter(staging, extra);
      return { run, session: await service.createMerge(run.runId, target.id) };
    }
    const independent = await prepare('fisher', '王明');
    let item = independent.session.items.find((entry) => entry.type === 'character');
    assert.equal(item.characterId, 'fisher'); assert.equal(item.before, null);
    assert.ok(item.identityCandidates.some((entry) => entry.id === 'doctor'));
    for (const entry of independent.session.items) await merge.resolveConflict(independent.session.sessionId, entry.id, 'left');
    await merge.finalizeMerge(independent.session.sessionId);
    assert.equal((await data.readCharacter(target.dir, 'doctor')).role, '医生');
    assert.equal((await data.readCharacter(target.dir, 'fisher')).role, '渔夫');
    const alias = await prepare('alias', '王医生');
    item = alias.session.items.find((entry) => entry.type === 'character');
    await merge.resolveConflict(alias.session.sessionId, item.id, 'left', { matchCharacterId: 'doctor' });
    const restored = (await merge.getMergeSession(alias.session.sessionId)).items.find((entry) => entry.id === item.id);
    assert.equal(restored.identityTarget, 'doctor'); assert.equal(JSON.parse(restored.leftContent).id, 'doctor');
    await data.writeCharacter(target.dir, { id: 'doctor', name: '王明', role: '用户新编辑' });
    for (const entry of alias.session.items.filter((entry) => entry.id !== item.id)) await merge.resolveConflict(alias.session.sessionId, entry.id, 'right');
    await assert.rejects(merge.finalizeMerge(alias.session.sessionId), { code: 'stale_import_review' });
    assert.equal((await data.readCharacter(target.dir, 'doctor')).role, '用户新编辑');
    await service.cancel(alias.run.runId);
    assert.equal((await service.get(alias.run.runId)).state, 'cancelled');
    assert.equal(await data.readCharacter(target.dir, 'alias'), null);
    // Legacy v2 items can offer different targets. Never union their choices,
    // or use another item's snapshot to repair a missing or inconsistent one.
    const legacy = await prepare('teacher', '老师', { id: 'other', name: '其他人' });
    const materials = require('../src/main/import/mergeSessions');
    const copy = structuredClone(await merge.getMergeSession(legacy.session.sessionId));
    assert.equal(copy.schemaVersion, 2);
    const first = copy.items.find(entry => entry.characterId === 'teacher');
    const second = copy.items.find(entry => entry.characterId === 'other');
    const doctor = first.identityCandidates.find(c => c.id === 'doctor');
    first.identityCandidates = [doctor];
    second.identityCandidates = second.identityCandidates.filter(c => c.id !== 'doctor');
    await materials.saveMaterial(copy);
    await assert.rejects(merge.resolveConflict(copy.id, second.id, 'left', { matchCharacterId: 'doctor' }), /not offered/);
    await assert.rejects(merge.resolveConflict(copy.id, first.id, 'left', { matchCharacterId: 'fisher' }), /not offered/);
    const before = first.identityBaselines[doctor.relative];
    first.identityBaselines[doctor.relative] = first.identityBaselines['characters/fisher.json'];
    await materials.saveMaterial(copy);
    await assert.rejects(merge.resolveConflict(copy.id, first.id, 'left', { matchCharacterId: 'doctor' }), /baseline/);
    first.identityBaselines[doctor.relative] = before;
    await materials.saveMaterial(copy);
    await merge.resolveConflict(copy.id, first.id, 'left', { matchCharacterId: 'doctor' });
    const reopened = await merge.getMergeSession(copy.id, { sharedCharacters: true });
    assert.equal(reopened.schemaVersion, 2);
    assert.equal(reopened.identityCandidates, undefined);
    assert.equal(reopened.items.find(i => i.id === first.id).identityTarget, 'doctor');
    assert.deepEqual(reopened.items.find(i => i.id === second.id).identityCandidates.map(c => c.id), ['fisher']);
    await merge.resetItem(copy.id, first.id);
    assert.equal((await merge.getMergeSession(copy.id)).items.find(i => i.id === first.id).status, 'pending');
    await service.cancel(legacy.run.runId);
    console.log('TEST_PASS independent same-name formal readback, explicit alias binding, persisted choice, concurrent edit guard and cancellation');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
