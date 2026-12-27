'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function legacyConfig() {
  const direct = { providerId: 'provider-a', modelId: 'model-a', params: { temperature: 0.42 } };
  const fallback = { providerId: 'provider-b', modelId: 'model-b', params: { temperature: 0.55 } };
  const missing = { providerId: 'missing-provider', modelId: 'missing-model' };
  return {
    schemaVersion: 3,
    revision: 7,
    providers: [
      {
        id: 'provider-a', name: 'Provider A', adapterId: 'openai-chat-completions', baseUrl: 'https://a.invalid/v1',
        auth: { mode: 'bearer', secretRef: 'provider:a:api-key', headerName: 'Authorization' },
        models: [{ id: 'model-a', name: 'Model A', capabilities: { contextWindow: 128000, maxOutputTokens: 4096 },
          // A stale success marker must not authorize a different protocol.
          verification: { responses: 'ok', tools: 'ok', credentialRevision: 3 } }],
      },
      {
        id: 'provider-b', name: 'Provider B', adapterId: 'anthropic-messages', baseUrl: 'https://b.invalid',
        auth: { mode: 'x-api-key', secretRef: 'provider:b:api-key', headerName: 'x-api-key' },
        models: [{ id: 'model-b', name: 'Model B', capabilities: { contextWindow: 64000, maxOutputTokens: 2048 } }],
      },
    ],
    profiles: [
      { id: 'profile-direct', targetsByDriver: {
        'direct-api': { primary: direct, fallbacks: [fallback] },
        'claude-code-vscode': { primary: fallback, fallbacks: [] },
      } },
      { id: 'profile-external', targetsByDriver: { codex: { primary: missing, fallbacks: [fallback, direct] } } },
      { id: 'profile-recovery', targetsByDriver: { 'direct-api': { primary: missing, fallbacks: [fallback] } } },
    ],
    routing: { defaultProfileId: 'profile-direct', systemAssignments: { chat: 'profile-external' },
      subagentAssignments: { 'sa-writer': 'profile-recovery' } },
    migration: { source: 'model-config-v3', warnings: ['保留原警告'] },
  };
}

test('v3 providers migrate once to unverified v9 connections, preserving credentials and the complete backup', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-model-v3-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = root;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    await fs.rm(root, { recursive: true, force: true });
  });
  const legacy = legacyConfig();
  const file = path.join(root, 'model-config.json');
  const backup = path.join(root, 'migration-backups', 'responses-connections-v1', 'model-config-pre-v6.json');
  const secret = 'fixture-only-v3-value';
  await fs.writeFile(file, JSON.stringify(legacy));
  await fs.writeFile(path.join(root, 'secrets.json'), JSON.stringify({
    schemaVersion: 2, records: { 'provider:a:api-key': { plain: true, value: secret, revision: 3 } },
  }));

  const config = require('../src/main/modelConfig');
  const [snapshot, state] = await Promise.all([config.publicSnapshot(), config.load()]);
  const disk = await fs.readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(disk), state);
  assert.deepEqual(JSON.parse(await fs.readFile(backup, 'utf8')), legacy);
  if (process.platform !== 'win32') assert.equal((await fs.stat(backup)).mode & 0o077, 0);
  for (const value of [state, snapshot]) {
    assert.equal(value.schemaVersion, 9);
    assert.equal(value.revision, 1);
    assert.equal(value.activeSelection, null);
    assert.equal(value.connections.length, 2);
    assert.equal(value.credentials.length, 2);
    assert.equal(JSON.stringify(value).includes(secret), false);
    for (const key of ['providers', 'profiles', 'routing', 'migration']) assert.equal(Object.hasOwn(value, key), false);
    assert.doesNotMatch(JSON.stringify(value), /targetsByDriver|direct-api|claude-code-vscode|profile-external/);
  }

  for (const provider of legacy.providers) {
    const connection = snapshot.connections.find(item => item.baseUrl === provider.baseUrl);
    assert.equal(connection.name, provider.name);
    assert.equal(connection.kind, 'api');
    assert.deepEqual(connection.auth, provider.auth.mode === 'bearer' ? { mode: 'bearer' } : { mode: 'header', headerName: 'x-api-key' });
    const credential = snapshot.credentials.find(item => item.id === connection.credentialId);
    assert.equal(credential.secretRef, provider.auth.secretRef);
    assert.equal(credential.connectionCount, 1);
    const [model] = connection.models;
    assert.equal(connection.models.length, 1);
    assert.equal(model.id, provider.models[0].id);
    assert.equal(model.name, provider.models[0].name);
    for (const [key, expected] of Object.entries(provider.models[0].capabilities)) assert.equal(model.capabilities[key], expected);
    assert.equal(model.verification.responses, 'unknown');
    assert.equal(model.verification.tools, 'unknown');
    assert.equal(model.verification.credentialRevision, null);
    await assert.rejects(config.setActive({ connectionId: connection.id, modelId: model.id }), /先通过文本验证/u);
  }
  const [present, missing] = legacy.providers.map(provider =>
    snapshot.credentials.find(item => item.secretRef === provider.auth.secretRef));
  assert.deepEqual(present.secretStatus, { present: true, readable: true, issue: null, revision: 3 });
  assert.deepEqual(missing.secretStatus, { present: false, readable: false, issue: 'missing', revision: 0 });
  assert.equal((await config.credentialSecret(present.id)).value, secret);
  await assert.rejects(config.credentialSecret(missing.id), { code: 'credential_unavailable' });
  await assert.rejects(config.activeRoute(), { code: 'responses_provider_required' });
  const first = snapshot.connections.find(item => item.credentialId === present.id);
  await assert.rejects(config.activeRoute(first.id, 'model-a'), { code: 'responses_provider_required' });
  assert.deepEqual(await config.publicSnapshot(), snapshot);
  assert.equal(await fs.readFile(file, 'utf8'), disk);

  const edited = await config.saveCredential({ id: present.id, name: '已重命名' }, snapshot.revision);
  assert.equal(edited.revision, snapshot.revision + 1);
  assert.equal(edited.credentials.find(item => item.id === present.id).name, '已重命名');
  assert.deepEqual(await config.load(), edited);
  assert.equal((await config.credentialSecret(present.id)).value, secret);
  assert.deepEqual(JSON.parse(await fs.readFile(backup, 'utf8')), legacy);
});

test('desktop and LAN expose current model settings without the retired direct driver or legacy chat bridge', async () => {
  const config = require('../src/main/modelConfig');
  const desktop = require('../preload').createManaApi({});
  const window = {};
  vm.runInNewContext(require('../src/main/lan/remoteServer')._debug.bridgeScript(), { window });
  for (const api of [desktop, window.mana]) {
    assert.equal(typeof api.modelConfig.snapshot, 'function');
    assert.equal(typeof api.modelConfig.saveConnection, 'function');
    assert.equal(api.chatCompletions, undefined);
    assert.equal(api.modelConfig.saveProfile, undefined);
    assert.equal(api.modelConfig.resolveTargets, undefined);
  }
  assert.equal(config.saveProfile, undefined);
  assert.equal(config.resolveTargets, undefined);

  const read = file => fs.readFile(path.join(__dirname, '..', file), 'utf8');
  for (const file of ['src/main/index.js', 'preload.js', 'src/main/lan/remoteServer.js']) {
    assert.doesNotMatch(await read(file), /registerLegacyChatCompletionsIpc|chatCompletions|mana-chat-completions/u);
  }
  assert.doesNotMatch(await read('src/main/store/appConfig.js'), /offlineMockEnabled/u);
  assert.doesNotMatch(await read('src/App.jsx'), /RuntimeDriverSettings|case 'runtime'/u);
  assert.doesNotMatch(JSON.stringify(require('../package.json').build?.asarUnpack || []), /claudeCli/u);
  for (const file of ['src/services/remoteAI.js', 'src/services/agentApiConfig.js', 'src/components/AgentApiSettings.jsx']) {
    await assert.rejects(read(file), { code: 'ENOENT' });
  }
});
