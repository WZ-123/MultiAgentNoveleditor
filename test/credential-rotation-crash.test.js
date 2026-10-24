'use strict';
// Real production storage, real SIGKILL, then fresh-process recovery. Fake keys only.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const out = path.resolve('artifacts/chat-chain-audit/credential-rotation-2026-10-20/recovery');
const phases = ['secret-before-rename', 'secret-after-rename', 'config-before-rename', 'config-after-rename', 'cleanup-before-rename', 'cleanup-after-rename', 'after-return'];
async function worker(mode, phase) {
  const dir = process.env.MANA_USER_DATA_ROOT;
  assert.ok(path.basename(dir).startsWith('mana-credential-crash-'), 'fault injector only accepts its own temporary root');
  const config = require('../src/main/modelConfig');
  const secrets = require('../src/main/store/secrets');
  const selection = { connectionId: 'shared-a', modelId: 'one' };
  if (mode === 'seed') {
    await config.saveCredential({ id: 'shared', name: 'Fake shared credential', apiKey: 'FAKE-CRASH-OLD' });
    await config.saveCredential({ id: 'other', apiKey: 'FAKE-UNRELATED' });
    for (const id of ['shared-a', 'shared-b', 'other']) {
      await config.saveConnection({ id, credentialId: id === 'other' ? 'other' : 'shared', baseUrl: 'https://crash-fixture.invalid/v1', models: [{ id: 'one' }, { id: 'two' }] });
      for (const modelId of ['one', 'two']) for (const mode of ['responses', 'tools']) await config.updateModelVerification({ connectionId: id, modelId, mode, ok: true, credentialRevision: 1 });
    }
    await config.setActive(selection);
    await config.mutateState(s => { s.connections[0].name = 'Unrelated edit preserved'; s.setupOperations.push({ id: 'pending', status: 'awaiting_model', credentialId: 'shared', credentialRevision: 1 }); });
    return { revision: (await config.load()).revision };
  }
  if (mode === 'rotate') {
    let secretsWrites = 0;
    const rename = fs.rename;
    const hold = async point => {
      if (point !== phase) return;
      process.send({ type: 'boundary', point });
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    };
    fs.rename = async (from, to) => {
      const target = path.resolve(String(to));
      let point;
      if (target === path.join(dir, 'model-config.json')) point = 'config';
      if (target === path.join(dir, 'secrets.json')) point = ++secretsWrites === 1 ? 'secret' : 'cleanup';
      if (point) await hold(`${point}-before-rename`);
      const result = await rename(from, to);
      if (point) await hold(`${point}-after-rename`);
      return result;
    };
    const state = await config.load();
    await config.saveCredential({ id: 'shared', apiKey: 'FAKE-CRASH-NEW' }, state.revision);
    await hold('after-return');
    throw Error('requested crash boundary was never reached');
  }
  const state = await config.load();
  const committed = ['config-after-rename', 'cleanup-before-rename', 'cleanup-after-rename', 'after-return'].includes(phase);
  const key = await config.credentialSecret('shared');
  assert.equal(key.value, committed ? 'FAKE-CRASH-NEW' : 'FAKE-CRASH-OLD');
  assert.equal(key.revision, committed ? 2 : 1);
  assert.equal(state.connections[0].name, 'Unrelated edit preserved');
  assert.deepEqual(state.activeSelection, { ...selection, reasoningEffort: null });
  assert.equal(state.setupOperations[0].credentialRevision, 1, 'pending operation cannot be silently rebound');
  for (const c of state.connections) for (const m of c.models) {
    assert.equal(m.verification.responses, c.credentialId === 'shared' && committed ? 'unknown' : 'ok');
    assert.equal(m.verification.tools, c.credentialId === 'shared' && committed ? 'unknown' : 'ok');
  }
  assert.equal((await config.credentialSecret('other')).value, 'FAKE-UNRELATED');
  const { ModelSetupService } = require('../src/main/modelConfig/setupService');
  const pending = { ...state.setupOperations[0], connectionId: 'shared-a', originalConnection: state.connections[0] };
  const setup = new ModelSetupService();
  if (committed) await assert.rejects(setup.ensureCurrent(pending), { code: 'model_config_stale' });
  else await setup.ensureCurrent(pending);
  if (committed) {
    await assert.rejects(config.activeRoute(), { code: 'responses_provider_required' });
    await assert.rejects(config.updateModelVerification({ ...selection, mode: 'responses', ok: true, credentialRevision: 1 }), { code: 'verification_obsolete' });
    const before = await fs.readFile(path.join(dir, 'secrets.json'), 'utf8');
    await assert.rejects(config.saveCredential({ id: 'shared', apiKey: 'FAKE-STALE' }, state.revision - 1), { code: 'model_config_stale' });
    assert.equal(await fs.readFile(path.join(dir, 'secrets.json'), 'utf8'), before);
  } else {
    assert.equal((await config.activeRoute()).apiKey, 'FAKE-CRASH-OLD');
    await config.saveCredential({ id: 'shared', apiKey: 'FAKE-CRASH-NEW' }, state.revision);
  }
  // Recovery is explicit. This test records synthetic verification evidence;
  // the separate UI test performs the native provider probes and formal edit.
  for (const mode of ['responses', 'tools']) await config.updateModelVerification({ ...selection, mode, ok: true, credentialRevision: 2 });
  await config.setActive(selection);
  assert.equal((await config.activeRoute()).apiKey, 'FAKE-CRASH-NEW');
  await config.saveCredential({ id: 'shared', apiKey: 'FAKE-CRASH-THIRD' });
  assert.equal((await config.credentialSecret('shared')).revision, 3);
  await assert.rejects(config.activeRoute(), { code: 'responses_provider_required' });
  await assert.rejects(config.deleteCredential('shared'), { code: 'credential_in_use' });
  return { phase, committed, recovered: true, secretRevision: key.revision, sharedModels: 4, unrelatedModels: 2, stalePendingPreserved: true, retryAndRotateAgain: true };
}
function launch(mode, dir, phase) {
  const child = fork(__filename, ['--worker', mode, phase || ''], { env: { ...process.env, MANA_USER_DATA_ROOT: dir, MANA_AUTOMATED_TEST: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '', result, killed = false;
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('message', message => {
      if (message.type === 'boundary') { assert.equal(mode, 'rotate'); assert.equal(message.point, phase); killed = child.kill('SIGKILL'); }
      if (message.type === 'result') result = message.value;
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (mode === 'rotate' ? killed && signal === 'SIGKILL' : code === 0 && result) resolve(result || { phase, signal });
      else reject(Error(`${mode}/${phase}: unexpected exit ${code}/${signal}\n${output}`));
    });
  });
}
async function main() {
  await fs.mkdir(out, { recursive: true });
  const results = [];
  for (const phase of phases) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mana-credential-crash-')));
    try {
      await launch('seed', dir);
      const crash = await launch('rotate', dir, phase);
      const recovered = await launch('recover', dir, phase);
      results.push({ ...crash, ...recovered });
      console.log('CRASH_PASS', phase, recovered.committed ? 'new reference + invalidated evidence' : 'old reference + old evidence');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
  await fs.writeFile(path.join(out, 'crash-results.json'), JSON.stringify({ actualSignal: 'SIGKILL', freshProcessPerRecovery: true, results }, null, 2));
  console.log(`credential-rotation-crash: ok (${results.length} SIGKILL boundaries)`);
}
if (process.argv[2] === '--worker') worker(process.argv[3], process.argv[4]).then(value => process.send({ type: 'result', value }, () => process.exit(0))).catch(e => { console.error(e); process.exit(1); });
else main().catch(e => { console.error(e); process.exitCode = 1; });
