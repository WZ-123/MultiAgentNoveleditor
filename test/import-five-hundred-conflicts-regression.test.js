'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const merge = require('../src/main/import/mergeEngine');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-import-many-conflicts-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  try {
    const createdStaging = await require('../src/main/import/stagingProject').createStagingProject({ chapters: [], metadata: { title: '兼容入口测试' } });
    const staging = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', createdStaging.importId);
    const targetNovel = await require('../src/main/store/novels').createNovel({ dir: path.join(root, 'novel'), title: '目标' });
    const novel = targetNovel.dir;
    fs.mkdirSync(path.join(staging, 'characters'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'characters'), { recursive: true });
    for (let index = 0; index < 501; index += 1) {
      const file = `character-${String(index).padStart(3, '0')}.json`;
      const id = `character-${String(index).padStart(3, '0')}`;
      fs.writeFileSync(path.join(staging, 'characters', file), JSON.stringify({ id, name: `角色 ${index}`, background: `导入版本 ${index} IMPORT_${index}_END` }), 'utf8');
      fs.writeFileSync(path.join(novel, 'characters', file), JSON.stringify({ id, name: `角色 ${index}`, background: `目标版本 ${index} TARGET_${index}_END` + 'a'.repeat(300) }), 'utf8');
    }
    const session = await merge.createMergeSession(staging, targetNovel.id, novel, { sharedCharacters: true });
    assert.equal(session.items.length, 501);
    assert.equal(new Set(session.items.map((item) => item.id)).size, 501);
    assert.equal(session.items.every((item) => item.type === 'character' && item.status === 'pending'), true);
    assert.equal(session.items.some((item) => item.label === '角色 0'), true);
    assert.equal(session.items.some((item) => item.label === '角色 250'), true);
    assert.equal(session.items.some((item) => item.label === '角色 500'), true);
    assert.deepEqual(await merge.getMergeSummary(session.sessionId), { total: 501, resolved: 0, disputed: 0, pending: 501 });
    const file = path.join(process.env.MANA_USER_DATA_ROOT, 'import-merge-sessions', session.sessionId + '.json');
    function checkMaterial() {
      const text = fs.readFileSync(file, 'utf8');
      const material = JSON.parse(text);
      assert.equal(material.characterSources.length, 501);
      assert.ok(material.items.every(item => !item.identityCandidates && !item.identityBaselines));
      assert.ok(text.split('TARGET_500_END').length - 1 <= 4, 'each target must use constant space across all items');
    }
    checkMaterial();
    const item = session.items[0];
    assert.equal(session.identityCandidates.length, 501);
    assert.equal(JSON.stringify(session).split('TARGET_500_END').length - 1, 3);
    const selected = await merge.resolveConflict(session.sessionId, item.id, 'left', { matchCharacterId: null, sharedCharacters: true });
    assert.equal(selected.identityCandidates, undefined);
    assert.equal(selected.identityBaselines, undefined);
    const restored = await merge.getMergeSession(session.sessionId, { sharedCharacters: true });
    assert.equal(restored.items[0].identityTarget, null);
    assert.equal(restored.items[1].identityTarget, 'character-001');
    assert.deepEqual(restored.identityCandidates, session.identityCandidates);
    assert.equal(JSON.stringify(restored).split('TARGET_500_END').length - 1, 3);
    await merge.resetItem(session.sessionId, item.id);
    const reset = await merge.getMergeSession(session.sessionId, { sharedCharacters: true });
    assert.equal(reset.items[0].status, 'pending');
    assert.deepEqual(reset.identityCandidates, session.identityCandidates);
    checkMaterial();
    console.log('IMPORT-B06 passed: a 501-conflict merge session retains every target/staging resource and complete conflict accounting.');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT; else process.env.MANA_USER_DATA_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { run };
