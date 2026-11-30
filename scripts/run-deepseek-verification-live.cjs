'use strict';
// Zero-argument use remains the historical local probe. The release flag uses
// only its in-memory credential and checks the official Flash model.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

class ReleaseFailure extends Error {}

async function withIsolatedService(prefix, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  process.env.MANA_USER_DATA_ROOT = root;
  let service;
  try {
    const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
    service = new CodexSessionService();
    return await run(service);
  } finally {
    try {
      if (service) await service.dispose();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
}

async function runLegacyProbe() {
  const source = process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT || path.join(os.homedir(), 'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const config = JSON.parse(await fs.readFile(path.join(source, 'model-config.json'), 'utf8'));
  const connection = config.connections.find((c) => c.templateId === 'deepseek');
  const credential = config.credentials.find((c) => c.id === connection?.credentialId);
  const secrets = JSON.parse(await fs.readFile(path.join(source, 'secrets.json'), 'utf8'));
  const record = secrets.records[credential?.secretRef];
  if (!record?.plain || !record.value) throw new Error('No readable DeepSeek credential');

  await withIsolatedService('mana-deepseek-verification-', async (service) => {
    const models = require('../src/main/modelConfig');
    await models.saveCredential({ id: 'test-key', name: 'Isolated live test', apiKey: record.value });
    await models.saveConnection({ ...connection, id: 'test', credentialId: 'test-key', models: connection.models.map((m) => ({ ...m, verification: {} })) });
    for (const modelId of ['deepseek-v4-flash', 'deepseek-v4-pro']) {
      for (const mode of ['responses', 'tools']) {
        const start = Date.now();
        await service.verifyModel({ connectionId: 'test', modelId, mode, reasoningEffort: 'max' });
        console.log(JSON.stringify({ modelId, mode, effort: 'max', ok: true, elapsedMs: Date.now() - start }));
      }
    }
  });
}

async function runReleaseFlash() {
  const apiKey = process.env.MANA_DEEPSEEK_LIVE_KEY?.trim();
  if (!apiKey) {
    throw new ReleaseFailure('DeepSeek release verification failed: credential is missing.');
  }

  const rows = [];
  await withIsolatedService('mana-deepseek-release-', async (service) => {
    const { templateById } = require('../src/main/modelConfig/providerTemplates');
    const template = templateById('deepseek');
    const modelId = 'deepseek-v4-flash';
    const candidateRoute = {
      connection: {
        id: 'deepseek-release-flash',
        name: 'DeepSeek release Flash',
        kind: 'api',
        templateId: 'deepseek',
        baseUrl: template.documentedBases[0],
        auth: { mode: 'bearer' },
        discovery: { status: 'manual' },
      },
      model: { id: modelId, capabilities: {}, verification: {} },
      apiKey,
      credentialRevision: 1,
      fingerprint: 'deepseek-release-flash',
    };

    for (const effort of ['max', 'none']) {
      for (const mode of ['responses', 'tools']) {
        let verified;
        try {
          verified = await service.verifyModel({
            mode,
            reasoningEffort: effort,
            candidateRoute: { ...candidateRoute, reasoningEffort: effort },
          });
        } catch {
          throw new ReleaseFailure(`DeepSeek release verification failed at ${effort}:${mode}.`);
        }
        if (verified?.ok !== true
          || verified.connectionId !== candidateRoute.connection.id
          || verified.modelId !== modelId
          || verified.mode !== mode) {
          throw new ReleaseFailure(`DeepSeek release verification failed at ${effort}:${mode}.`);
        }
        rows.push({
          connectionId: verified.connectionId,
          modelId: verified.modelId,
          mode: verified.mode,
          effort,
          ok: true,
        });
      }
    }
  });

  for (const row of rows) console.log(JSON.stringify(row));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    try {
      await runLegacyProbe();
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 1 && args[0] === '--release-flash') return runReleaseFlash();
  throw new Error('Unknown argument');
}

main().catch((error) => {
  if (error instanceof ReleaseFailure) {
    console.error(error.message);
  } else {
    console.error('DeepSeek verification failed.');
  }
  process.exitCode = 1;
});
