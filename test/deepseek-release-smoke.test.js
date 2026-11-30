'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const project = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-release-smoke-'));
const preload = path.join(scratch, 'preload.cjs'), log = path.join(scratch, 'calls.jsonl');
const source = path.join(scratch, 'poison-local-source'), key = 'synthetic-release-private-key';
const script = path.join(project, 'scripts/run-deepseek-verification-live.cjs');

function calls() {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
}
function run(secret = key, mutation = '') {
  fs.rmSync(log, { force: true });
  return spawnSync(process.execPath, ['--require', preload, script, '--release-flash'], {
    cwd: project, encoding: 'utf8',
    env: {
      ...process.env, MANA_DEEPSEEK_KEY_SOURCE_ROOT: source,
      MANA_DEEPSEEK_LIVE_KEY: secret, MANA_USER_DATA_ROOT: source,
      SMOKE_KEY: key, SMOKE_MUTATION: mutation, SMOKE_LOG: log,
      SMOKE_SERVICE: path.join(project, 'src/main/codex-runtime/codexSessionService')
    }
  });
}

test('release Flash smoke uses only its credential and fails closed', () => {
  try {
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'model-config.json'), JSON.stringify({ connections: [{ templateId: 'deepseek', credentialId: 'local', models: [] }], credentials: [{ id: 'local', secretRef: 'local' }] }));
    fs.writeFileSync(path.join(source, 'secrets.json'), JSON.stringify({ records: { local: { plain: true, value: 'synthetic-local-key' } } }));
    fs.writeFileSync(preload, String.raw`'use strict';
const fs = require('node:fs');
const { CodexSessionService } = require(process.env.SMOKE_SERVICE);
const deny = () => { throw new Error('network blocked'); };
for (const id of ['node:http', 'node:https']) Object.assign(require(id), { request: deny, get: deny });
global.fetch = deny;
CodexSessionService.prototype.verifyModel = async function ({ candidateRoute: route, mode, reasoningEffort: effort }) {
  const call = { modelId: route.model.id, baseUrl: route.connection.baseUrl, mode, effort,
    credentialMatches: route.apiKey === process.env.SMOKE_KEY,
    dataRoot: process.env.MANA_USER_DATA_ROOT };
  fs.appendFileSync(process.env.SMOKE_LOG, JSON.stringify(call) + '\n');
  const mutation = process.env.SMOKE_MUTATION;
  const inject = effort === 'none' && mode === 'tools';
  if (inject && mutation === 'reject') throw new Error(route.apiKey);
  return { ok: !inject || mutation !== 'false', connectionId: inject && mutation === 'connection' ? 'wrong' : route.connection.id,
    modelId: inject && mutation === 'model' ? 'wrong' : route.model.id, mode: inject && mutation === 'mode' ? 'wrong' : mode };
};
CodexSessionService.prototype.dispose = async function () {};
`);
    const catalog = JSON.parse(fs.readFileSync(path.join(project, 'test-scripts.json'), 'utf8'));
    assert.equal(catalog.scripts['test:deepseek:release'], 'node scripts/run-deepseek-verification-live.cjs --release-flash');
    const release = fs.readFileSync(path.join(project, '.github/workflows/release.yml'), 'utf8');
    const match = release.match(/^  live-provider-smoke:\r?\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m);
    assert.ok(match);
    const job = match[0];
    assert.match(job, /^    needs: security-preflight\r?$/m);
    assert.match(job, /^    environment: live-provider-smoke\r?$/m);
    const preparation = job.indexOf('      - run: npm test -- prepare:codex-runtime');
    const command = job.indexOf('        run: npm test -- test:deepseek:release');
    assert.ok(preparation >= 0 && command > preparation);
    const releaseStep = job.split(/^      - /m).slice(1).find((step) => step.includes('run: npm test -- test:deepseek:release'));
    assert.ok(releaseStep);
    assert.match(releaseStep, /^          MANA_DEEPSEEK_LIVE_KEY: \$\{\{ secrets\.DEEPSEEK_LIVE_SMOKE_KEY \}\}\r?$/m);
    const expected = ['max', 'none'].flatMap((effort) =>
      ['responses', 'tools'].map((mode) => ({ connectionId: 'deepseek-release-flash', modelId: 'deepseek-v4-flash', mode, effort, ok: true }))
    );
    const passed = run();
    assert.equal(passed.status, 0, passed.stderr);
    assert.deepEqual(passed.stdout.trim().split('\n').map(JSON.parse), expected);
    const succeeded = calls();
    assert.deepEqual(succeeded.map(({ dataRoot, ...call }) => call), expected.map(({ effort, mode }) => ({ modelId: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com', mode, effort, credentialMatches: true })));
    for (const call of succeeded) {
      assert.ok(call.dataRoot !== source && !fs.existsSync(call.dataRoot));
    }
    assert.ok(!`${passed.stdout}${passed.stderr}${fs.readFileSync(log, 'utf8')}`.includes(key));
    for (const mutation of ['model', 'connection', 'mode', 'false', 'reject']) {
      const failed = run(key, mutation);
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, '');
      assert.match(failed.stderr, /DeepSeek release verification failed at none:tools/);
      assert.ok(!failed.stderr.includes(key));
      const attempted = calls();
      assert.equal(attempted.length, 4);
      for (const call of attempted) {
        assert.ok(call.dataRoot !== source && !fs.existsSync(call.dataRoot));
      }
    }
    for (const secret of ['', ' \t ']) {
      const failed = run(secret);
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, '');
      assert.match(failed.stderr, /credential is missing/);
      assert.ok(!failed.stderr.includes(key));
      assert.deepEqual(calls(), []);
    }
    assert.equal(fs.readFileSync(path.join(source, 'model-config.json'), 'utf8'),
      JSON.stringify({ connections: [{ templateId: 'deepseek', credentialId: 'local', models: [] }], credentials: [{ id: 'local', secretRef: 'local' }] }));
    assert.equal(fs.readFileSync(path.join(source, 'secrets.json'), 'utf8'),
      JSON.stringify({ records: { local: { plain: true, value: 'synthetic-local-key' } } }));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
