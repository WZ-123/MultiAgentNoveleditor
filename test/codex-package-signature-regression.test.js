'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const asar = require('@electron/asar');
const { assessMacSignature } = require('../scripts/verify-packaged-codex-runtime');
const { assessDeepSignature } = require('../scripts/verify-release-package');
const crypto = require('node:crypto');
const { aggregate, EXPECTED_TARGETS } = require('../scripts/aggregate-release-receipts');
const { completedEvents } = require('./fixtures/fake-responses-server');
const { verifyAsar, verifyAsarFileList } = require('../scripts/verify-package');

function verifyReasoningRedactionRegression() {
  const { verifyReasoningEvidence } = require('../scripts/verify-packaged-responses');
  const privateMarker = 'SYNTHETIC_PRIVATE_REASONING_SENTINEL';
  const publicMarker = 'SYNTHETIC_PUBLIC_CONTROL';
  const fixture = {
    privateMarker,
    publicMarker,
    nativeReasoning: `synthetic native notification retains ${privateMarker}`,
    ui: {
      events: [{ type: 'response.output_text.done', text: `${publicMarker}:ui.events` }],
      runState: { status: 'completed', output: { text: `${publicMarker}:ui.runState` } },
      conversationState: { messages: [{ role: 'assistant', content: [{ type: 'output_text', text: `${publicMarker}:ui.conversationState` }] }] },
      history: [{ role: 'assistant', content: [{ type: 'output_text', text: `${publicMarker}:ui.history` }] }]
    },
    feedback: {
      outbox: [{ id: 'synthetic-feedback', rating: 'positive', note: `${publicMarker}:feedback.outbox` }],
      relayFields: { event: 'feedback', payload: { note: `${publicMarker}:feedback.relayFields` } }
    },
    diagnostics: {
      taskLog: [{ event: 'task.completed', detail: `${publicMarker}:diagnostics.taskLog` }],
      feedbackLogs: [{ event: 'feedback.sent', detail: `${publicMarker}:diagnostics.feedbackLogs` }]
    }
  };
  assert.deepEqual(verifyReasoningEvidence(fixture), {
    reasoningRedacted: true,
    reasoningRedaction: { ui: true, feedback: true, diagnostics: true }
  });
  for (const invalidateNative of [
    (candidate) => { delete candidate.nativeReasoning; },
    (candidate) => { candidate.nativeReasoning = 'synthetic native notification without the private sentinel'; }
  ]) {
    const candidate = structuredClone(fixture);
    invalidateNative(candidate);
    assert.throws(() => verifyReasoningEvidence(candidate));
  }
  const fields = [
    ['ui', 'events'], ['ui', 'runState'], ['ui', 'conversationState'], ['ui', 'history'],
    ['feedback', 'outbox'], ['feedback', 'relayFields'],
    ['diagnostics', 'taskLog'], ['diagnostics', 'feedbackLogs']
  ];
  for (const [surface, field] of fields) {
    const absent = structuredClone(fixture);
    delete absent[surface][field];
    assert.throws(() => verifyReasoningEvidence(absent));

    const noControl = structuredClone(fixture);
    noControl[surface][field] = JSON.parse(
      JSON.stringify(noControl[surface][field]).split(publicMarker).join('synthetic-public-without-control')
    );
    assert.throws(() => verifyReasoningEvidence(noControl));

    const leak = structuredClone(fixture);
    const value = leak[surface][field];
    if (Array.isArray(value)) value.push({ nested: { marker: privateMarker } });
    else value.nested = { marker: privateMarker };
    assert.throws(() => verifyReasoningEvidence(leak));
  }
}

function info({ ok = true, teamId = '', authority = '' } = {}) {
  return { ok, teamId, authority, output: `TeamIdentifier=${teamId}` };
}

async function createArchive(temporaryRoot, caseName, omit = []) {
  const source = path.join(temporaryRoot, caseName, 'app');
  const resourcesRoot = path.join(temporaryRoot, caseName, 'resources');
  const appAsar = path.join(resourcesRoot, 'app.asar');
  fs.mkdirSync(resourcesRoot, { recursive: true });

  function write(relativePath, contents = 'export {};\n') {
    const destination = path.join(source, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
  }

  const dependencies = { '@scope/direct': '1.0.0', 'fake-plain': '1.0.0' };
  write('package.json', JSON.stringify({
    name: 'package-verification-fixture',
    version: '1.0.0',
    dependencies,
    devDependencies: { 'unused-dev': '1.0.0' },
  }));
  for (const dependency of Object.keys(dependencies)) {
    write(`node_modules/${dependency}/package.json`, JSON.stringify({ name: dependency, version: '1.0.0' }));
  }
  write('main.js', [
    "const runtime = require('./src/main/codex-runtime');",
    "const folder = require('./folder');",
    "if (process.env.NODE_ENV !== 'production') require('./test/nonshipped');",
    'module.exports = { runtime, folder };',
  ].join('\n'));
  write('preload.js');
  write('mcp-server-entry.js');
  write('folder/package.json', JSON.stringify({ main: './nested' }));
  write('folder/nested/package.json', JSON.stringify({ main: 'only.js' }));
  write('folder/nested/index.js', "module.exports = require('./only.js');\n");
  write('folder/nested/only.js', "module.exports = 'folder';\n");
  write('src/main/codex-runtime/codexSessionService.js');
  write('src/main/codex-runtime/index.js', "const saga = require('../import/importSaga');\nmodule.exports = saga;\n");
  write('src/main/import/importSaga.js', [
    "const fingerprint = require('./sourceFingerprint');",
    "const storage = require('./stagingStorage');",
    'module.exports = { fingerprint, storage };',
  ].join('\n'));
  write('src/main/import/sourceFingerprint.js', "module.exports = { fingerprint: 'archive' };\n");
  write('src/main/import/stagingStorage.js', "module.exports = require('./settings.json');\n");
  write('src/main/import/settings.json', JSON.stringify({ archived: true }));
  write('src/main/mcp/mutationService.js');
  write('src/domain/importCheck.mjs', "import { value } from './importCheckLeaf.mjs?archive=1#entry';\nexport { value };\n");
  write('src/domain/importCheckLeaf.mjs', 'export const value = 1;\n');
  write('dist/assets/entry.js');
  write('dist/assets/encoded name.js');
  write('dist/assets/nested/other.js');
  write('dist/assets/nested/preload.js');
  write('dist/assets/index.css', 'body { color: black; }\n');
  write('dist/index.html', [
    '<!doctype html>',
    '<html><head>',
    '  <link rel="modulepreload" crossorigin href="./assets/nested/preload.js#runtime">',
    '  <link rel="stylesheet" crossorigin href="./assets/index.css?inline=1">',
    '</head><body>',
    '  <script type="module" crossorigin src="./assets/entry.js?direct=1#boot"></script>',
    '  <script type="module" src="./assets/nested/other.js"></script>',
    '  <script type="module" src=./assets/encoded%20name.js></script>',
    '</body></html>',
  ].join('\n'));

  for (const relativePath of omit) {
    fs.rmSync(path.join(source, ...relativePath.split('/')), { recursive: true, force: true });
  }
  await finished(await asar.createPackage(source, appAsar));
  return { appAsar, resourcesRoot };
}

async function verifySyntheticArchives() {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-package-signature-'));
  try {
    const valid = await createArchive(temporaryRoot, 'valid');
    assert.deepEqual(verifyAsar(valid.resourcesRoot), {
      appAsar: valid.appAsar,
      fileCount: asar.listPackage(valid.appAsar).length,
    }, 'generated renderer resources and production dependencies must verify without requiring devDependencies');

    const invalidDirectoryMain = await createArchive(temporaryRoot, 'invalid-directory-main', ['folder/nested/index.js']);
    assert.throws(
      () => verifyAsar(invalidDirectoryMain.resourcesRoot),
      /main\.js: \.\/folder/u,
      'a directory main must not recursively honor a nested package manifest without an index file'
    );

    const missingInternal = await createArchive(temporaryRoot, 'missing-internal', ['src/main/import/sourceFingerprint.js']);
    assert.throws(
      () => verifyAsar(missingInternal.resourcesRoot),
      /importSaga\.js: \.\/sourceFingerprint/u,
      'a specifically referenced internal source file must not disappear from an otherwise complete archive'
    );

    const missingScoped = await createArchive(temporaryRoot, 'missing-scoped', ['node_modules/@scope/direct']);
    assert.throws(
      () => verifyAsar(missingScoped.resourcesRoot),
      /node_modules\/@scope\/direct\/package\.json/u,
      'a missing direct scoped production dependency must be identified'
    );

    const missingEntry = await createArchive(temporaryRoot, 'missing-entry', ['dist/assets/entry.js']);
    assert.throws(
      () => verifyAsar(missingEntry.resourcesRoot),
      /dist\/assets\/entry\.js/u,
      'the referenced entry script must not disappear while other JavaScript remains'
    );

    const missingCss = await createArchive(temporaryRoot, 'missing-css', ['dist/assets/index.css']);
    assert.throws(
      () => verifyAsar(missingCss.resourcesRoot),
      /dist\/assets\/index\.css/u,
      'the referenced stylesheet must not disappear while other assets remain'
    );

    const missingEncoded = await createArchive(temporaryRoot, 'missing-encoded', ['dist/assets/encoded name.js']);
    assert.throws(
      () => verifyAsar(missingEncoded.resourcesRoot),
      /dist\/assets\/encoded name\.js/u,
      'an unquoted percent-encoded renderer source must resolve to its archived filename'
    );
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function verifySyntheticResponsesFixture() {
  const plain = completedEvents({ model: 'fixture', text: 'public-control' });
  assert.deepEqual(plain.at(-1).response.output.map((item) => item.type), ['message']);
  assert.equal(plain.find((event) => event.type === 'response.output_text.delta').output_index, 0);
  const events = completedEvents({ model: 'fixture', text: 'public-control', reasoningSummary: 'opaque-test-token' });
  const output = events.at(-1).response.output;
  assert.deepEqual(output.map((item) => item.type), ['reasoning', 'message']);
  assert.equal(output[0].summary[0].text, 'opaque-test-token');
  const summaryEvents = events.filter((event) =>
    event.type === 'response.reasoning_summary_text.delta' || event.type === 'response.reasoning_summary_text.done');
  assert.deepEqual(summaryEvents.map((event) => event.item_id), [output[0].id, output[0].id]);
  const delta = events.find((event) => event.type === 'response.output_text.delta');
  assert.equal(delta.output_index, 1);
  assert.equal(delta.delta, 'public-control');
}

async function verifyAggregateReasoningGate() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-receipt-gate-'));
  const input = path.join(root, 'input');
  const output = path.join(root, 'manifest.json');
  const rejected = path.join(root, 'rejected.json');
  const originals = new Map();
  const write = (target, receipt) => fs.writeFileSync(
    path.join(input, `verification-receipt-${target}.json`), JSON.stringify(receipt));
  try {
    fs.mkdirSync(input, { recursive: true });
    for (const target of EXPECTED_TARGETS) {
      const [platform, arch] = target.split('-');
      const artifactName = `synthetic-artifact-${target}.bin`;
      const bytes = Buffer.from(`unique synthetic bytes for ${target}`);
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      fs.writeFileSync(path.join(input, artifactName), bytes);
      const receipt = {
        schemaVersion: 1, status: 'verified', signingPolicy: 'github-actions-unsigned',
        target, platform, arch, artifactName, artifactSha256: hash,
        appExecutableSha256: hash, codexSidecarSha256: hash, skillsSha256: hash,
        tests: {
          sidecarInitialize: true, asarStructure: true, resourceSecretScan: true,
          fakeProviderMcpTurn: true, cancellation: true, reasoningRedacted: true,
          reasoningRedaction: { ui: true, feedback: true, diagnostics: true },
          ...(platform === 'linux' ? { appImageVerified: true } : {}),
        },
        signature: { policy: 'github-actions-unsigned', signed: false },
      };
      originals.set(target, receipt);
      write(target, receipt);
    }
    const manifest = await aggregate({ input, output });
    assert.equal(manifest.receipts.length, EXPECTED_TARGETS.length);
    assert.deepEqual(manifest.receipts.map((receipt) => receipt.target).sort(), [...EXPECTED_TARGETS].sort());
    const cases = [
      ['missing reasoningRedacted', (r) => { delete r.tests.reasoningRedacted; }],
      ['false reasoningRedacted', (r) => { r.tests.reasoningRedacted = false; }],
      ['string reasoningRedacted', (r) => { r.tests.reasoningRedacted = 'true'; }],
      ['missing reasoningRedaction', (r) => { delete r.tests.reasoningRedaction; }],
      ['partial reasoningRedaction', (r) => { r.tests.reasoningRedaction = { ui: true }; }],
    ];
    for (const field of ['ui', 'feedback', 'diagnostics']) {
      cases.push(
        [`missing ${field}`, (r) => { delete r.tests.reasoningRedaction[field]; }],
        [`false ${field}`, (r) => { r.tests.reasoningRedaction[field] = false; }],
        [`string ${field}`, (r) => { r.tests.reasoningRedaction[field] = 'true'; }]);
    }
    for (const target of EXPECTED_TARGETS) {
      const original = originals.get(target);
      for (const [label, mutate] of cases) {
        const receipt = structuredClone(original);
        mutate(receipt);
        write(target, receipt);
        assert.equal(fs.existsSync(rejected), false);
        await assert.rejects(aggregate({ input, output: rejected }), `${target}: ${label}`);
        assert.equal(fs.existsSync(rejected), false);
        write(target, structuredClone(original));
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function run() {
  verifyReasoningRedactionRegression();
  const local = assessMacSignature(
    info({ teamId: 'not set' }),
    info({ teamId: '2DC432GLL2', authority: 'OpenAI release signature' }),
    false
  );
  assert.equal(local.signed, false, 'an unsigned local app must be reported, not misrepresented as release-signed');
  assert.equal(local.appTeamId, null);
  assert.equal(local.sidecarTeamId, '2DC432GLL2');
  assert.equal(assessDeepSignature(1, false), false, 'unsigned local package verification must continue without claiming a release signature');
  assert.throws(() => assessDeepSignature(1, true), /deep code signature/u, 'release verification must still fail closed on an invalid deep signature');

  assert.throws(() => assessMacSignature(
    info({ teamId: 'MANA_TEAM' }),
    info({ teamId: '2DC432GLL2' }),
    true
  ), /different signing identities/u, 'Release CI must fail if the nested sidecar keeps a different Team ID');

  const release = assessMacSignature(
    info({ teamId: 'MANA_TEAM', authority: 'Developer ID Application' }),
    info({ teamId: 'MANA_TEAM', authority: 'Developer ID Application' }),
    true
  );
  assert.equal(release.signed, true);
  assert.equal(release.teamId, 'MANA_TEAM');

  const rendererOnly = [
    '/main.js',
    '/preload.js',
    '/package.json',
    '/dist/index.html',
    '/dist/assets',
    '/dist/assets/nested/renderer.js',
    '/mcp-server-entry.js',
    '/src/main/codex-runtime/codexSessionService.js',
    '/src/main/mcp/mutationService.js',
  ];
  assert.equal(verifyAsarFileList(rendererOnly).fileCount, rendererOnly.length, 'nested Vite renderer assets must be accepted');
  const windowsRendererOnly = rendererOnly.map((file) => file.replaceAll('/', '\\'));
  assert.equal(
    verifyAsarFileList(windowsRendererOnly).fileCount,
    windowsRendererOnly.length,
    'Windows-style ASAR separators must be normalized for structure checks'
  );
  for (const nestedOutput of [
    '/dist/mac-arm64/Electron.app/Contents/Resources/app.asar',
    '/dist/linux-unpacked/resources/app.asar',
    '/dist/win-unpacked/resources/app.asar',
  ]) {
    assert.throws(
      () => verifyAsarFileList([...rendererOnly, nestedOutput]),
      /outside the renderer allowlist/u,
      `nested builder output must be rejected: ${nestedOutput}`
    );
  }
  verifySyntheticResponsesFixture();
  await verifyAggregateReasoningGate();
  await verifySyntheticArchives();
  console.log('TEST_PASS codex-package-signature-regression');
}

if (require.main === module) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { run };
