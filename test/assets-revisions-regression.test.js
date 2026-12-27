'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert');

async function run() {
  const ROOT = path.resolve(__dirname, '..');
  process.env.MANA_USER_DATA_ROOT = process.env.MANA_USER_DATA_ROOT || path.join(ROOT, 'tmp-test-assets-revisions-userdata');
  const novelData = require(path.join(ROOT, 'src/main/store/novelData'));
  const { novelPaths, ensureNovelLayout } = require(path.join(ROOT, 'src/main/store/paths'));
  const searchEngine = require(path.join(ROOT, 'src/main/search/searchEngine'));

  const results = { total: 0, passed: 0, failed: 0 };
  function pass(name, detail) {
    results.total += 1;
    results.passed += 1;
    console.log(`TEST_PASS ${name}${detail ? ': ' + detail : ''}`);
  }
  function fail(name, reason) {
    results.total += 1;
    results.failed += 1;
    console.log(`TEST_FAIL ${name}: ${reason}`);
  }

  const tmpRoot = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'mana-assets-revisions-'));
  const novelDir = path.join(tmpRoot, 'novel');
  const np = ensureNovelLayout(novelDir);

  try {
    await fs.writeFile(np.assetsMain, JSON.stringify({
      schemaVersion: 1,
      assets: [{
        id: 'moon-key',
        name: '月钥',
        type: '钥匙',
        description: '能打开月门的关键物品',
        exclusive: true,
        grantedTo: [{ charId: 'hero', at: '2026-01-01T00:00:00.000Z', note: '初始持有' }],
      }],
    }, null, 2), 'utf8');

    const migrated = await novelData.listAssets(novelDir);
    const itemPath = path.join(novelPaths(novelDir).assetItems, 'moon-key.json');
    const itemExists = !!(await fs.stat(itemPath).catch(() => null));
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].schemaVersion, 2);
    assert.equal(itemExists, true);
    pass('AR1_asset_legacy_index_migrates_to_item_files', 'legacy assets.json migrated to assets/items');

    const baseGrantedTo = migrated[0].grantedTo;
    await novelData.grantAsset(novelDir, {
      assetId: 'moon-key',
      charId: 'sidekick',
      baseGrantedTo,
      at: '2026-01-02T00:00:00.000Z',
      note: '临时交接',
    });
    let staleError = null;
    try {
      await novelData.revokeAsset(novelDir, {
        assetId: 'moon-key',
        charId: 'hero',
        baseGrantedTo,
      });
    } catch (err) {
      staleError = err;
    }
    assert.match(String(staleError?.message || ''), /snapshot mismatch/i);
    pass('AR2_asset_grant_rejects_stale_snapshot', 'baseGrantedTo protects asset grants');

    await novelData.writeChapterWithMeta(novelDir, 'chapter-001.md', '# 第一章\n\n旧正文', { title: '第一章' });
    await novelData.createChapterRevision(novelDir, 'chapter-001.md', '# 第一章\n\n旧正文', { title: '第一章' }, {
      source: 'manual',
      revisionLabel: '初始版本',
    });
    await novelData.writeChapterWithMeta(novelDir, 'chapter-001.md', '# 第一章\n\n新正文', { title: '第一章' }, { baseContent: '# 第一章\n\n旧正文' });
    await novelData.createChapterRevision(novelDir, 'chapter-001.md', '# 第一章\n\n新正文', { title: '第一章' }, {
      source: 'manual',
      revisionLabel: '新版本',
    });
    const revisions = await novelData.listChapterRevisions(novelDir, 'chapter-001.md');
    assert.ok(revisions.length >= 2);
    const older = revisions.find((revision) => revision.label === '初始版本');
    const readOlder = await novelData.readChapterRevision(novelDir, 'chapter-001.md', older.id);
    assert.match(readOlder.content, /旧正文/);
    const restored = await novelData.restoreChapterRevision(novelDir, 'chapter-001.md', older.id, { previewHash: readOlder.previewHash, targetHash: readOlder.targetHash, baseContent: await novelData.readChapter(novelDir, 'chapter-001.md') });
    assert.match(restored.content, /旧正文/);
    assert.match(await novelData.readChapter(novelDir, 'chapter-001.md'), /旧正文/);
    pass('AR3_chapter_revisions_roundtrip_and_restore', 'revision list/read/restore works');

    const { results: searchResults } = await searchEngine.searchNovel(novelDir, '月钥', { categories: ['assets'] });
    assert.equal(searchResults.some((result) => result.type === 'asset' && result.target.assetId === 'moon-key'), true);
    pass('AR4_asset_search_returns_asset_targets', 'asset search finds migrated assets');

    const isolated = ensureNovelLayout(path.join(tmpRoot, 'isolated'));
    await novelData.upsertAsset(isolated.root, { id: 'room:key', grantedTo: [{ charId: 'hero' }], origin: 'house' });
    assert.strictEqual(await novelData.readAsset(isolated.root, 'room_key'), null);
    await novelData.deleteAsset(isolated.root, 'room_key');
    const second = await novelData.upsertAsset(isolated.root, { id: 'room_key' });
    assert.deepStrictEqual(second.grantedTo, []);
    assert.strictEqual(second.origin, undefined);
    await novelData.upsertAsset(isolated.root, { id: '💧', name: '水滴' });
    assert.equal((await novelData.readAsset(isolated.root, '💧')).name, '水滴');
    await novelData.deleteAsset(isolated.root, 'room_key');
    assert.equal((await novelData.readAsset(isolated.root, 'room:key')).grantedTo[0].charId, 'hero');
    pass('AR5_distinct_asset_ids_never_share_data_or_deletion');

    const old = ensureNovelLayout(path.join(tmpRoot, 'legacy-items'));
    const cleaned = path.join(old.assetItems, 'room_key.json');
    const random = path.join(old.assetItems, 'asset-old-random.json');
    await fs.writeFile(cleaned, JSON.stringify({ id: 'room:key', grantedTo: [{ charId: 'hero' }], extra: true }));
    await fs.writeFile(random, JSON.stringify({ id: '💧', name: '水滴' }));
    await novelData.upsertAsset(old.root, { id: 'room_key', name: '另一把钥匙' });
    await novelData.upsertAsset(old.root, { id: '💧', description: '清水' });
    const edits = [
      { assetId: 'room:key', operations: [{ action: 'revoke', charId: 'hero' }] },
      { assetId: 'room_key', operations: [{ action: 'grant', charId: 'guard' }] },
      { assetId: '💧', operations: [{ action: 'grant', charId: 'guide' }] },
    ];
    await assert.rejects(novelData.applyAssetPatch(old.root, {
      edits: [edits[0], { ...edits[1], baseGrantedTo: [{ charId: 'hero' }] }],
    }), /snapshot mismatch/);
    assert.deepStrictEqual((await novelData.readAsset(old.root, 'room:key')).grantedTo, [{ charId: 'hero' }]);
    const patched = await novelData.applyAssetPatch(old.root, { edits });
    assert.deepStrictEqual(patched.assetIds, ['room:key', 'room_key', '💧']);
    const original = JSON.parse(await fs.readFile(cleaned, 'utf8'));
    assert.equal(original.extra, true);
    assert.equal(original.grantedTo[0].revoked, true);
    assert.equal(JSON.parse(await fs.readFile(random, 'utf8')).description, '清水');
    const summaries = JSON.parse(await fs.readFile(old.assetsMain, 'utf8')).assets;
    assert.deepStrictEqual(Object.fromEntries(summaries.map(item => [item.id, item.activeHolders])),
      { 'room:key': [], room_key: ['guard'], '💧': ['guide'] });
    await novelData.deleteAsset(old.root, 'room:key');
    await assert.rejects(fs.stat(cleaned), { code: 'ENOENT' });
    assert.equal((await novelData.readAsset(old.root, 'room_key')).grantedTo[0].charId, 'guard');
    await novelData.deleteAsset(old.root, '💧');
    await assert.rejects(fs.stat(random), { code: 'ENOENT' });
    pass('AR6_legacy_paths_preserve_identity_through_patch_and_delete');

    const catalog = ensureNovelLayout(path.join(tmpRoot, 'catalog'));
    const ids = ['room:key', 'room_key', '💧', '.', 'door..lock', 'A', 'a'];
    await fs.writeFile(catalog.assetsMain, JSON.stringify({ schemaVersion: 1, assets: ids.map(id => ({ id, note: id })) }));
    assert.equal((await novelData.listAssets(catalog.root)).length, ids.length);
    assert.equal((await fs.readdir(catalog.assetItems)).length, ids.length);
    for (const id of ids) assert.equal((await novelData.readAsset(catalog.root, id)).note, id);
    pass('AR7_legacy_catalog_migrates_without_collapsing_nonportable_ids');

    const broken = ensureNovelLayout(path.join(tmpRoot, 'broken'));
    const conflict = { code: 'ambiguous_entity_identity' };
    for (const assets of [[{ id: 'ok' }, { id: 'ok' }], [{ id: 'ok' }, { name: '无编号' }]]) {
      const text = JSON.stringify({ schemaVersion: 1, assets });
      await fs.writeFile(broken.assetsMain, text);
      await assert.rejects(novelData.listAssets(broken.root), conflict);
      assert.deepStrictEqual(await fs.readdir(broken.assetItems), []);
      assert.equal(await fs.readFile(broken.assetsMain, 'utf8'), text);
    }
    const summary = JSON.stringify({ schemaVersion: 2, storage: 'items', assets: [{ id: 'missing', activeHolders: ['hero'] }] });
    await fs.writeFile(broken.assetsMain, summary);
    await assert.rejects(novelData.upsertAsset(broken.root, { id: 'missing' }), conflict);
    assert.deepStrictEqual(await fs.readdir(broken.assetItems), []);
    assert.equal(await fs.readFile(broken.assetsMain, 'utf8'), summary);
    const valid = path.join(broken.assetItems, 'valid.json');
    await fs.writeFile(valid, JSON.stringify({ id: 'valid', name: '可读' }));
    const mixed = JSON.stringify({ schemaVersion: 1, assets: [{ id: 'unmigrated', description: '旧资料' }] });
    await fs.writeFile(broken.assetsMain, mixed);
    assert.equal((await novelData.listAssets(broken.root))[0].name, '可读');
    await assert.rejects(novelData.deleteAsset(broken.root, 'valid'), conflict);
    assert.equal(await fs.readFile(broken.assetsMain, 'utf8'), mixed);
    await fs.unlink(broken.assetsMain);
    for (const filename of ['one.json', 'two.json']) {
      await fs.writeFile(path.join(broken.assetItems, filename), JSON.stringify({ id: 'duplicate' }));
    }
    assert.equal((await novelData.readAsset(broken.root, 'valid')).name, '可读');
    await assert.rejects(novelData.readAsset(broken.root, 'duplicate'), conflict);
    await assert.rejects(novelData.deleteAsset(broken.root, 'duplicate'), conflict);
    await assert.rejects(novelData.grantAsset(broken.root, { assetId: 'duplicate', charId: 'hero' }), conflict);
    assert.deepStrictEqual((await fs.readdir(broken.assetItems)).sort(), ['one.json', 'two.json', 'valid.json']);
    await assert.rejects(fs.stat(broken.assetsMain), { code: 'ENOENT' });
    pass('AR8_conflicting_or_incomplete_stores_never_guess_or_overwrite');

    const links = ensureNovelLayout(path.join(tmpRoot, 'links'));
    const outside = path.join(tmpRoot, 'outside.json');
    const protectedText = JSON.stringify({ id: 'outside', secret: 'other project' });
    await fs.writeFile(outside, protectedText);
    await novelData.upsertAsset(links.root, { id: 'inside' });
    await fs.symlink(outside, path.join(links.assetItems, 'outside.json'));
    assert.equal((await novelData.readAsset(links.root, 'inside')).id, 'inside');
    await assert.rejects(novelData.readAsset(links.root, 'outside'), { code: 'invalid_resource_name' });
    await assert.rejects(novelData.deleteAsset(links.root, 'outside'), { code: 'invalid_resource_name' });
    assert.equal(await fs.readFile(outside, 'utf8'), protectedText);
    pass('AR9_symlinks_do_not_expose_or_modify_another_asset');
  } catch (err) {
    fail('AR_harness', err?.stack || String(err));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }

  console.log('');
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  console.log('TEST_DONE');
  return results;
}

if (require.main === module) {
  run().then((results) => {
    process.exit(results.failed > 0 ? 1 : 0);
  }).catch((err) => {
    console.error('TEST_FAIL harness_error:', err?.stack || String(err));
    process.exit(1);
  });
}

module.exports = { runAssetsRevisionsRegression: run };
