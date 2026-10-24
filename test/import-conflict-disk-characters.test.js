'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const assessed = [];
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === './semanticEvidence' && parent?.filename.endsWith('/conflictDetector.js')) {
    return { assess: async (task, subject, source) => {
      const [local, imported] = source.slice('现有版本：\n'.length).split('\n导入版本：\n').map(JSON.parse);
      assessed.push({ task, subject, local, imported });
      return { status: 'different', authority: 'deterministic-fixture', reason: 'fixture comparison only' };
    } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { detectConflicts } = require('../src/main/import/conflictDetector');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-conflict-disk-'));
  try {
    const dir = path.join(root, 'characters');
    await fs.mkdir(dir, { recursive: true });
    const local = Array.from({ length: 12 }, (_, i) => ({ id: `person-${i}`, name: `人物${i}`, background: `已有资料${i}` }));
    const imported = local.map(card => ({ ...card, background: `${card.background}；本次补充` }));
    await Promise.all(local.map(card => fs.writeFile(path.join(dir, `${card.id}.json`), JSON.stringify(card))));
    // A memory file can share the exact card identity but is never a character card.
    await fs.writeFile(path.join(dir, 'person-0.memory.json'), JSON.stringify({ ...local[0], background: '记忆而非角色卡' }));
    const report = await detectConflicts({ characters: imported }, root);
    assert.equal(report.conflicts.length, 12, 'all twelve on-disk cards must reach conflict preview, excluding memory');
    for (const card of local) {
      const conflict = report.conflicts.find(item => item.localTarget === card.name);
      assert.ok(conflict, `missing ${card.id}`);
      assert.deepEqual(JSON.parse(conflict.localContent), card);
      assert.deepEqual(JSON.parse(conflict.importedContent), imported.find(item => item.id === card.id));
    }
    console.log('PASS twelve real disk cards produce twelve complete same-ID differences; memory is excluded');
    assert.equal(assessed.length, 8, 'existing semantic comparison budget remains eight');
    for (const entry of assessed) {
      assert.equal(entry.subject.resource, 'character');
      assert.deepEqual(entry.local, local.find(card => card.id === entry.local.id));
      assert.deepEqual(entry.imported, imported.find(card => card.id === entry.imported.id));
    }
    assert.equal(report.conflicts.filter(item => item.semanticStatus === 'unverified').length, 4);
    console.log('PASS semantic fixture receives actual complete card objects; remaining four stay unverified');
    assessed.length = 0;
    assert.equal((await detectConflicts({ characters: local }, root)).summary.total, 0);
    assert.equal(assessed.length, 0);
    assert.equal((await detectConflicts({ characters: imported }, path.join(root, 'missing'))).summary.total, 0);
    console.log('PASS identical cards and absent character directory produce no false differences');
  } finally {
    Module._load = originalLoad;
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
