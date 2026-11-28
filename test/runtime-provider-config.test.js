'use strict';

// Real App Server configuration round-trip; no model or network request.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-provider-config-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  const provider = {
    name: 'Quoted "provider"\n第二行', base_url: 'http://127.0.0.1:9',
    wire_api: 'responses', requires_openai_auth: false, request_max_retries: 0,
    query_params: { 'quoted"key': 'value" }\nmodel_provider = "openai' },
  };
  const primary = new CodexProcessManager({ providerConfig: {
    model_provider: 'mana_responses', model_providers: { mana_responses: provider },
  } });
  const identity = new CodexProcessManager({ identityOnly: true,
    modelCatalog: { models: require('../src/main/codex-runtime/identityModelContracts.json').models.slice(0, 1) },
    providerConfig: { model_provider: 'openai' } });
  try {
    const client = await primary.start();
    const config = (await client.request('config/read', { includeLayers: false })).config;
    assert.equal(config.model_provider, 'mana_responses');
    for (const [key, value] of Object.entries(provider)) assert.deepEqual(config.model_providers.mana_responses[key], value);
    const before = await fs.readFile(path.join(primary.codexHome, 'config.toml'), 'utf8');
    const other = await identity.start();
    assert.equal((await other.request('config/read', { includeLayers: false })).config.model_provider, 'openai');
    assert.equal(await fs.readFile(path.join(primary.codexHome, 'config.toml'), 'utf8'), before);
    assert.equal((await client.request('config/read', { includeLayers: false })).config.model_provider, 'mana_responses');
    console.log('runtime-provider-config: ok (real CLI provider binding, quoted values, shared-home isolation)');
  } finally {
    await identity.stop(); await primary.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
