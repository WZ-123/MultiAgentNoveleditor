'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function runCharacterCanonicalIdRegressionTest() {
  const ROOT = path.resolve(__dirname, '..');
  const novelData = require(path.join(ROOT, 'src/main/store/novelData'));
  const { novelPaths } = require(path.join(ROOT, 'src/main/store/paths'));
  const results = { total: 0, passed: 0, failed: 0 };
  let novelDir = '';

  async function check(name, fn) {
    results.total += 1;
    try {
      await fn();
      results.passed += 1;
      console.log(`TEST_PASS ${name}`);
    } catch (error) {
      results.failed += 1;
      console.log(`TEST_FAIL ${name}: ${error?.stack || error}`);
    }
  }

  try {
    novelDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-character-canonical-id-'));
    const np = novelPaths(novelDir);
    await novelData.writeCharacter(novelDir, {
      id: 'shiratsuyu-rion',
      name: '调月莉音',
      originalName: '白露里音',
      aliases: ['莉音', '小调月'],
      role: '主角',
      personality: '谨慎。',
    });

    await check('CCID1_patch_by_name_preserves_canonical_id_and_file', async () => {
      const patched = await novelData.patchCharacter(novelDir, '调月莉音', {
        id: 'invented-name-derived-id',
        personality: '谨慎，但会主动核对证据。',
      });

      assert.equal(patched.id, 'shiratsuyu-rion');
      assert.equal(patched.personality, '谨慎，但会主动核对证据。');
      const files = (await fs.readdir(np.characters)).filter((file) => file.endsWith('.json')).sort();
      assert.deepEqual(files, ['shiratsuyu-rion.json']);
      await assert.rejects(fs.access(path.join(np.characters, '调月莉音.json')));
      await assert.rejects(fs.access(path.join(np.characters, 'invented-name-derived-id.json')));
    });

    await check('CCID2_patch_by_alias_reuses_same_canonical_record', async () => {
      const patched = await novelData.patchCharacter(novelDir, '莉音', {
        role: '视角主角',
      });

      assert.equal(patched.id, 'shiratsuyu-rion');
      assert.equal(patched.role, '视角主角');
      const listed = await novelData.listCharacters(novelDir);
      assert.equal(listed.length, 1);
      assert.equal(listed[0].id, 'shiratsuyu-rion');
      assert.equal((await novelData.readCharacter(novelDir, '莉音'))?.id, 'shiratsuyu-rion');
      assert.deepEqual(
        (await fs.readdir(np.characters)).filter((file) => file.endsWith('.json')).sort(),
        ['shiratsuyu-rion.json']
      );
    });

    await check('CCID3_name_and_alias_updates_do_not_duplicate_character_index', async () => {
      const index = await novelData.listCharacterIndex(novelDir);
      assert.equal(index.length, 1);
      assert.equal(index[0].id, 'shiratsuyu-rion');
      assert.equal(index[0].name, '调月莉音');
    });

    await check('CCID4_delete_never_falls_back_to_a_different_character_alias', async () => {
      const alias = '小调月';
      await novelData.writeCharacter(novelDir, { id: alias, name: '另一个人' });
      assert.equal((await novelData.deleteCharacter(novelDir, alias)).id, alias);
      assert.equal(await novelData.deleteCharacter(novelDir, alias), null);
      assert.equal(await novelData.readCharacter(novelDir, alias, { exact: true }), null);
      assert.equal((await novelData.readCharacter(novelDir, alias)).id, 'shiratsuyu-rion');
    });

    await check('CCID5_malformed_or_duplicated_cards_never_authorize_writes', async () => {
      const file = path.join(np.characters, 'damaged.json');
      const invalidUtf8 = Buffer.concat([Buffer.from('{"id":"damaged","name":"'), Buffer.from([255]), Buffer.from('"}')]);
      for (const raw of [Buffer.from('null'), Buffer.from('[]'), invalidUtf8, Buffer.from('{"id":"shiratsuyu-rion"}')]) {
        await fs.writeFile(file, raw);
        await assert.rejects(novelData.readCharacter(novelDir, 'damaged'));
        await assert.rejects(novelData.writeCharacter(novelDir, { id: 'damaged', name: '禁止覆盖' }));
        await assert.rejects(novelData.rebuildCharacterIndex(novelDir));
        assert.deepEqual(await fs.readFile(file), raw);
      }
      await fs.unlink(file);
    });

    await check('CCID6_linked_cards_and_indexes_cannot_lend_an_identity', async () => {
      const other = path.join(novelDir, 'outside.json');
      const card = path.join(np.characters, 'foreign.json');
      await fs.writeFile(other, '{"id":"foreign","name":"另一份资料"}');
      for (const link of [fs.link, fs.symlink]) {
        await link(other, card);
        await assert.rejects(novelData.readCharacter(novelDir, 'foreign'), { code: 'invalid_resource_name' });
        await assert.rejects(novelData.listCharacterIndex(novelDir), { code: 'invalid_resource_name' });
        await assert.rejects(novelData.deleteCharacter(novelDir, 'foreign'), { code: 'invalid_resource_name' });
        await fs.unlink(card);
        await fs.unlink(np.charactersIndex);
        await link(other, np.charactersIndex);
        await assert.rejects(novelData.listCharacterIndex(novelDir), { code: 'invalid_resource_name' });
        await assert.rejects(novelData.writeCharacter(novelDir, { id: 'x' }), { code: 'invalid_resource_name' });
        await fs.unlink(np.charactersIndex);
        await novelData.rebuildCharacterIndex(novelDir);
      }
    });

    await check('CCID7_stored_cards_need_stable_identity_but_legacy_names_are_readable', async () => {
      const file = path.join(np.characters, 'legacy.json');
      for (const invalid of [{}, { name: '💧' }, { name: '---' }]) {
        const raw = JSON.stringify(invalid);
        await fs.writeFile(file, raw);
        await assert.rejects(novelData.listCharacters(novelDir), { code: 'invalid_resource_name' });
        await assert.rejects(novelData.listCharacterIndex(novelDir), { code: 'invalid_resource_name' });
        assert.equal(await fs.readFile(file, 'utf8'), raw);
      }
      await fs.writeFile(file, JSON.stringify({ __raw: JSON.stringify({ name: '旧名', extension: { kept: true } }) }));
      assert.equal((await novelData.readCharacter(novelDir, 'legacy')).id, '旧名');
      const patched = await novelData.patchCharacter(novelDir, '旧名', { role: '旅客' });
      assert.deepEqual(patched.extension, { kept: true });
      await assert.rejects(fs.access(file), { code: 'ENOENT' });
      await novelData.writeCharacter(novelDir, { id: '💧', name: '💧' });
      assert.equal((await novelData.readCharacter(novelDir, '💧', { exact: true })).id, '💧');
    });
  } catch (error) {
    results.total += 1;
    results.failed += 1;
    console.log(`TEST_FAIL CCID_harness: ${error?.stack || error}`);
  } finally {
    if (novelDir) await fs.rm(novelDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log('');
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  console.log('TEST_DONE');
  if (results.failed > 0) process.exitCode = 1;
  return results;
}

module.exports = { runCharacterCanonicalIdRegressionTest };

if (require.main === module) {
  runCharacterCanonicalIdRegressionTest().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
