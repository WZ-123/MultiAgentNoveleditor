'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const copy = x => JSON.parse(JSON.stringify(x));
function fixture() {
  const verification = { responses: 'ok', tools: 'ok', credentialRevision: 1, byEffort: { default: { responses: 'ok', tools: 'ok', credentialRevision: 1 } } };
  const state = { schemaVersion: process.env.MANA_ROTATION_BASELINE ? 8 : 9, revision: 7, credentials: [{ id: 'key-a', name: 'A', secretRef: 'ref-a' }], connections: ['conn-a', 'conn-b'].map(id => ({ id, credentialId: 'key-a', baseUrl: 'https://fixture.invalid/v1', models: ['one', 'two'].map(id => ({ id, verification })) })), activeSelection: { connectionId: 'conn-a', modelId: 'one', reasoningEffort: null }, setupOperations: [] };
  const disk = { config: copy(state), secrets: { schemaVersion: 2, records: { 'ref-a': { plain: true, value: 'FAKE-OLD', revision: 1 } } } };
  let hook = async () => {};
  let afterHook = async () => {};
  const json = { readJson: async (p, fallback) => Object.hasOwn(disk, p) ? copy(disk[p]) : fallback, writeJson: async (p, value) => { await hook(p, value); disk[p] = copy(value); await afterHook(p, value); } };
  const mocks = { 'node:fs/promises': { mkdir: async () => {}, chmod: async () => {} }, './paths': { paths: () => ({ secrets: 'secrets', root: '/fixture', modelConfig: 'config' }) }, '../store/paths': { paths: () => ({ secrets: 'secrets', root: '/fixture', modelConfig: 'config' }) }, './jsonStore': json, '../store/jsonStore': json };
  function moduleAt(file, extra = {}) { const mod = { exports: {} }; vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: id => Object.hasOwn(extra, id) ? extra[id] : Object.hasOwn(mocks, id) ? mocks[id] : require(require.resolve(id, { paths: [path.dirname(file)] })), module: mod, exports: mod.exports, process, URL, setTimeout, clearTimeout }, { filename: file }); return mod.exports; }
  const secrets = moduleAt(process.env.MANA_ROTATION_BASELINE ? path.join(process.env.MANA_ROTATION_BASELINE, 'secrets.js') : path.join(root, 'src/main/store/secrets.js'));
  const configFile = process.env.MANA_ROTATION_BASELINE ? path.join(process.env.MANA_ROTATION_BASELINE, 'index.js') : path.join(root, 'src/main/modelConfig/index.js');
  const config = moduleAt(configFile, { '../store/secrets': secrets, './modelMetadata': require('../src/main/modelConfig/modelMetadata') });
  return { config, secrets, disk, hook: fn => { hook = fn; }, afterHook: fn => { afterHook = fn; } };
}
function gate() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
async function run() {
  // A read that creates, upgrades or recovers an empty configuration is a writer.
  for (const initial of [null, { schemaVersion: 7, revision: 3 }, { schemaVersion: 9, revision: 3 }]) {
    const f = fixture(), entered = gate(), resume = gate();
    if (initial === null) delete f.disk.config;
    else f.disk.config = initial;
    if (initial?.schemaVersion === 9) {
      f.disk['/fixture/providers.json'] = { providers: [{ id: 'legacy', baseUrl: 'https://legacy.invalid', models: ['old'] }] };
    }
    let pauseFirstWrite = true;
    f.hook(async file => {
      if (file !== 'config' || !pauseFirstWrite) return;
      pauseFirstWrite = false;
      entered.release();
      await resume.promise;
    });
    const openingSettings = f.config.load();
    await entered.promise;
    const saving = f.config.saveCredential({ id: 'first', apiKey: 'FAKE-FIRST' });
    await new Promise(resolve => setImmediate(resolve));
    resume.release();
    const [, saved] = await Promise.all([openingSettings, saving]);
    assert.deepEqual(f.disk.config, copy(saved), 'cold-start migration cannot overwrite a saved credential');
    assert.equal((await f.config.credentialSecret('first')).value, 'FAKE-FIRST');
    if (initial?.schemaVersion === 9) assert.equal(f.disk.config.connections[0].models[0].id, 'old');
  }
  // An edit without a required revision may commit after a pending write,
  // but must not replay the configuration it read before that write finished.
  for (const edit of [
    (config, revision) => config.saveConnection({ id: 'conn-a', name: 'Renamed connection' }, revision),
    (config, revision) => config.deleteConnection('conn-b', revision),
    (config, revision) => config.saveCodexSubscription([{ id: 'fixture-model' }], revision),
  ]) {
    const f = fixture();
    const entered = gate(), resume = gate();
    f.hook(async p => {
      if (p === 'config') { entered.release(); await resume.promise; }
    });
    const pending = f.config.mutateState(state => { state.selectionNotice = 'concurrent change'; });
    await entered.promise;
    const second = edit(f.config, null);
    const implicitConflict = assert.rejects(edit(f.config, undefined), { code: 'model_config_stale' });
    await new Promise(resolve => setImmediate(resolve));
    resume.release();
    await Promise.all([pending, second, implicitConflict]);
    assert.equal(f.disk.config.selectionNotice, 'concurrent change');
    assert.equal(f.disk.config.revision, 9);
    await assert.rejects(edit(f.config, 7), { code: 'model_config_stale', message: '模型配置已被其他窗口修改，请刷新后重试' });
    assert.equal((await edit(f.config, '9')).revision, 10, 'legacy numeric-string revisions remain accepted');
  }
  // Exact original interleaving: hold secret write, submit another normal edit, release.
  {
    const f = fixture(), entered = gate(), resume = gate();
    f.disk.config.credentials.push({ id: 'unrelated', name: 'Other', secretRef: 'ref-other' });
    f.disk.config.connections.push({ ...copy(f.disk.config.connections[0]), id: 'unrelated', credentialId: 'unrelated' });
    await f.secrets.setSecret('ref-other', 'FAKE-OTHER');
    f.hook(async p => { if (p === 'secrets') { entered.release(); await resume.promise; } });
    const rotation = f.config.saveCredential({ id: 'key-a', name: 'A', apiKey: 'FAKE-NEW' }, 7).then(value => ({ value }), error => ({ error }));
    await Promise.race([entered.promise, rotation.then(r => { if(r.error) throw r.error; throw new Error('rotation never wrote secrets'); })]);
    const edit = f.config.mutateState(s => { s.connections[0].name = 'Concurrent name'; });
    const late = f.config.updateModelVerification({ connectionId: 'conn-a', modelId: 'one', mode: 'responses', ok: true, credentialRevision: 1 }).then(() => null, error => error.code);
    await new Promise(resolve => setImmediate(resolve));
    resume.release();
    const result = await rotation; await edit;
    assert.equal(result.error, undefined, 'accepted rotation must commit with its invalidation; original returns stale after changing Key');
    assert.equal((await f.config.credentialSecret('key-a')).value, 'FAKE-NEW');
    assert.equal(f.disk.config.connections[0].name, 'Concurrent name');
    assert.equal(await late, 'verification_obsolete');
    for (const c of f.disk.config.connections.filter(c => c.credentialId === 'key-a')) for (const m of c.models) assert.equal(m.verification.responses, 'unknown');
    assert.equal(f.disk.config.connections.find(c => c.id === 'unrelated').models[0].verification.responses, 'ok');
    await assert.rejects(f.config.activeRoute(), e => e.code === 'responses_provider_required');
  }
  {
    const f = fixture(); const before = copy(f.disk);
    await assert.rejects(f.config.saveCredential({ id: 'key-a', apiKey: 'FAKE-NEW' }, 6), e => e.code === 'model_config_stale');
    assert.deepEqual(f.disk, before, 'stale submission performs no writes');
    for (const failAt of ['secrets', 'config']) {
      f.hook(async p => { if (p === failAt) throw new Error('fixture write failure'); });
      await assert.rejects(f.config.saveCredential({ id: 'key-a', apiKey: 'FAKE-NEW' }, 7));
      assert.deepEqual(f.disk.config, before.config);
      assert.equal((await f.config.activeRoute()).apiKey, 'FAKE-OLD');
    }
  }
  {
    const f = fixture();
    f.afterHook(async p => { if (p === 'config') throw new Error('fixture post-rename durability failure'); });
    await assert.rejects(f.config.saveCredential({ id: 'key-a', apiKey: 'FAKE-NEW' }, 7), e => e.code === 'credential_save_uncertain');
    assert.equal((await f.config.credentialSecret('key-a')).value, 'FAKE-NEW', 'ambiguous write must retain the referenced staged record');
    assert.equal(f.disk.config.connections[0].models[0].verification.responses, 'unknown');
    await assert.rejects(f.config.activeRoute(), e => e.code === 'responses_provider_required');
  }
  {
    const f = fixture();
    await f.config.saveCredential({ id: 'key-a', name: 'Renamed' }, 7);
    assert.equal((await f.config.activeRoute()).credentialRevision, 1, 'rename preserves verification');
    await f.config.saveCredential({ id: 'key-a', apiKey: 'FAKE-NEW' }, 8);
    await assert.rejects(f.config.updateModelVerification({ connectionId: 'conn-a', modelId: 'one', mode: 'responses', ok: true, credentialRevision: 1 }), e => e.code === 'verification_obsolete');
    const secret = await f.config.credentialSecret('key-a');
    assert.equal(secret.revision, 2);
    await f.config.updateModelVerification({ connectionId: 'conn-a', modelId: 'one', mode: 'responses', ok: true, credentialRevision: 2 });
    await f.config.updateModelVerification({ connectionId: 'conn-a', modelId: 'one', mode: 'tools', ok: true, credentialRevision: 2 });
    await f.config.setActive({ connectionId: 'conn-a', modelId: 'one' });
    assert.equal((await f.config.activeRoute()).apiKey, 'FAKE-NEW');
    await f.config.saveCredential({ id: 'key-a', apiKey: 'FAKE-THIRD' });
    assert.equal((await f.config.credentialSecret('key-a')).revision, 3);
  }
  {
    const f = fixture();
    await f.secrets.setSecret('ref-a', 'FAKE-OUTSIDE');
    await assert.rejects(f.config.activeRoute(), e => e.code === 'responses_provider_required');
    await assert.rejects(f.config.setActive({ connectionId: 'conn-a', modelId: 'one' }));
    await assert.rejects(f.config.activeRoute('conn-a', 'one'), e => e.code === 'responses_provider_required');
    await f.config.updateModelVerification({ connectionId: 'conn-a', modelId: 'one', mode: 'tools', ok: true, credentialRevision: 2 });
    await assert.rejects(f.config.activeRoute(), e => e.code === 'responses_provider_required');
  }
  {
    const f = fixture();
    await Promise.all(Array.from({ length: 12 }, (_, i) => f.secrets.setSecret(`independent-${i}`, `FAKE-${i}`)));
    assert.equal(Object.keys(f.disk.secrets.records).length, 13, 'whole-store concurrent writes retain every record');
    await Promise.all([f.secrets.deleteSecret('independent-0'), f.secrets.setSecret('ref-a', 'FAKE-OTHER'), f.secrets.migratePlainRecords()]);
    assert.equal((await f.secrets.getSecretStatus('independent-0')).present, false);
    assert.equal((await f.secrets.getSecretStatus('ref-a')).revision, 2);
  }
  console.log('credential-rotation-consistency: ok (concurrent edit, stale, two storage failures, shared models, rename, late verification, route, reverify, repeated rotation, whole-secret-store writers)');
}
const watchdog = setTimeout(() => { console.error('credential regression timed out'); process.exit(1); }, 20000);
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(watchdog));
