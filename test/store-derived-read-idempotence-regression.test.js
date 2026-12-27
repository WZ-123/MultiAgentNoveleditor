'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const ROOT = path.resolve(__dirname, '..');
  const novelData = require(path.join(ROOT, 'src/main/store/novelData'));
  const { ensureNovelLayout } = require(path.join(ROOT, 'src/main/store/paths'));
  const novelDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-derived-read-idempotence-'));

  try {
    const np = ensureNovelLayout(novelDir);
    await novelData.writeCharacter(novelDir, { id: 'hero', name: '主角', role: '主角' });
    await fs.rm(np.charactersIndex, { force: true });
    const characters = await novelData.listCharacterIndex(novelDir, { persistRebuild: false });
    assert.equal(characters.length, 1);
    await assert.rejects(fs.stat(np.charactersIndex), { code: 'ENOENT' });

    const card = id => path.join(np.characters, id + '.json');
    const hero = { id: 'hero', name: '主角', personality: '直接改动' };
    await novelData.rebuildCharacterIndex(novelDir);
    await fs.writeFile(card('hero'), JSON.stringify(hero));
    await novelData.writeCharacter(novelDir, { id: 'ally', name: '朋友' });
    const list = options => novelData.listCharacterIndex(novelDir, options);
    assert.equal((await list()).find(item => item.id === 'hero').summary, hero.personality);

    const original = await fs.readFile(np.charactersIndex, 'utf8');
    await fs.unlink(card('hero'));
    await fs.writeFile(card('guest'), JSON.stringify({ id: 'guest', name: '过客' }));
    await fs.utimes(card('guest'), 1, 1);
    const ids = rows => rows.map(row => row.id).sort();
    assert.deepEqual(ids(await list({ persistRebuild: false })), ['ally', 'guest']);
    assert.equal(await fs.readFile(np.charactersIndex, 'utf8'), original);
    assert.deepEqual(ids(await list()), ['ally', 'guest']);

    // Legacy indexes lack source metadata. Revalidate rather than trusting the count.
    const { schemaVersion, generatedAt, characters: rows } = JSON.parse(original);
    const legacy = JSON.stringify({ schemaVersion, generatedAt, characters: rows });
    await fs.writeFile(np.charactersIndex, legacy);
    assert.deepEqual(ids(await list({ persistRebuild: false })), ['ally', 'guest']);
    assert.equal(await fs.readFile(np.charactersIndex, 'utf8'), legacy);
    await list();
    const readFile = fs.readFile;
    let reads = 0;
    fs.readFile = async (file, ...args) => {
      if (file === card('guest')) reads++;
      return readFile(file, ...args);
    };
    try {
      await list();
      assert.equal(reads, 0, 'a valid index must not reread card bodies');
      await novelData.patchCharacter(novelDir, '朋友', { role: '旅伴' });
      assert.equal(reads, 1, 'patch and index share one scan');
      reads = 0;
      await novelData.deleteCharacter(novelDir, 'ally');
      assert.equal(reads, 1, 'delete and index share one scan');
    } finally { fs.readFile = readFile; }
    for (const damaged of ['null', '{bad', '{"characters":[null]}', '{"characters":[{"id":"a"},{"id":"a"}]}']) {
      await fs.writeFile(np.charactersIndex, damaged);
      await assert.rejects(list());
      await assert.rejects(novelData.writeCharacter(novelDir, hero));
      await assert.rejects(novelData.deleteCharacter(novelDir, 'guest'));
      assert.equal(await fs.readFile(np.charactersIndex, 'utf8'), damaged);
      await fs.access(card('guest'));
      await assert.rejects(fs.access(card('hero')), { code: 'ENOENT' });
    }

    await novelData.upsertAsset(novelDir, { id: 'asset-1', name: '旧钥匙', type: '道具' });
    const indexBefore = await fs.readFile(np.assetsMain, 'utf8');
    const listed = await novelData.listAssets(novelDir);
    const read = await novelData.readAsset(novelDir, 'asset-1');
    const indexAfter = await fs.readFile(np.assetsMain, 'utf8');
    assert.equal(listed.length, 1);
    assert.equal(read?.name, '旧钥匙');
    assert.equal(indexAfter, indexBefore, 'normal asset reads must not refresh the derived index timestamp');

    console.log('TEST_PASS store-derived-read-idempotence-regression');
  } finally {
    await fs.rm(novelDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run().catch((error) => {
    console.log(`TEST_FAIL store-derived-read-idempotence-regression: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}

module.exports = { run };
