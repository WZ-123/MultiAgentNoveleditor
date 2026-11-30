'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const asar = require('@electron/asar');
const { assessMacSignature } = require('../scripts/verify-packaged-codex-runtime');
const {
  assessDeepSignature, findReleaseArtifact, resourcesForTarget, verifyLinuxAppImage, verifyReleasePackage,
} = require('../scripts/verify-release-package');
const { version: releaseVersion } = require('../package.json');
const crypto = require('node:crypto');
const { aggregate, EXPECTED_TARGETS } = require('../scripts/aggregate-release-receipts');
const { completedEvents } = require('./fixtures/fake-responses-server');
const { verifyAsar, verifyAsarFileList } = require('../scripts/verify-package');
const { withMountedDmg } = require('../scripts/verify-mac-dmg');
const { verifyReasoningEvidence, verifiedAppArchivePath } = require('../scripts/verify-packaged-responses');

function verifyReasoningRedactionRegression() {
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
    const linuxRouting = path.join(temporaryRoot, 'linux-routing');
    const topRuntime = path.join(linuxRouting, 'resources', 'codex-runtime');
    const nestedRuntime = path.join(linuxRouting, 'other', 'resources', 'codex-runtime');
    fs.mkdirSync(topRuntime, { recursive: true });
    fs.mkdirSync(nestedRuntime, { recursive: true });
    const writeReceipt = (runtimeRoot, target) => fs.writeFileSync(
      path.join(runtimeRoot, 'install-receipt.json'), JSON.stringify({ target }),
    );
    writeReceipt(topRuntime, 'linux-other');
    writeReceipt(nestedRuntime, 'linux-x64');
    assert.throws(() => resourcesForTarget(linuxRouting, 'linux-x64'), /expected one packaged Codex runtime/);
    writeReceipt(topRuntime, 'linux-x64');
    const selected = resourcesForTarget(linuxRouting, 'linux-x64');
    assert.equal(selected.runtimeRoot, topRuntime);
    assert.equal(selected.resourcesRoot, path.join(linuxRouting, 'resources'));
    const resourcesDirectory = path.join(temporaryRoot, 'resources');
    const otherDirectory = path.join(temporaryRoot, 'other-resources');
    const resourcesAlias = path.join(temporaryRoot, 'resources-alias');
    fs.mkdirSync(resourcesDirectory);
    fs.mkdirSync(otherDirectory);
    fs.symlinkSync(path.resolve(resourcesDirectory), resourcesAlias, process.platform === 'win32' ? 'junction' : 'dir');
    const expectedArchive = path.join(fs.realpathSync(resourcesDirectory), 'app.asar');
    assert.strictEqual(await verifiedAppArchivePath(resourcesAlias, resourcesDirectory), expectedArchive);
    assert.strictEqual(await verifiedAppArchivePath(resourcesDirectory, resourcesAlias), expectedArchive);
    await assert.rejects(verifiedAppArchivePath(resourcesDirectory, otherDirectory));
    await assert.rejects(verifiedAppArchivePath(resourcesDirectory, path.join(temporaryRoot, 'missing-resources')));
    for (const [platform, extension] of [['darwin', '.dmg'], ['win32', '.exe'], ['linux', '.AppImage']]) {
      const artifactDirectory = path.join(temporaryRoot, `discovery-${platform}`);
      fs.mkdirSync(artifactDirectory);
      const artifactPath = path.join(artifactDirectory, `Example App-1.2.3${extension}`);
      fs.writeFileSync(artifactPath, 'stub');
      assert.strictEqual(findReleaseArtifact(artifactDirectory, platform), artifactPath);
      assert.strictEqual(findReleaseArtifact(artifactDirectory, platform, artifactPath), artifactPath);
      const wrongExtension = path.join(artifactDirectory, 'Example App-1.2.3.zip');
      fs.writeFileSync(wrongExtension, 'stub');
      assert.throws(() => findReleaseArtifact(artifactDirectory, platform, wrongExtension), /must have/);
      const directoryArtifact = path.join(temporaryRoot, `directory-${platform}${extension}`);
      fs.mkdirSync(directoryArtifact);
      assert.throws(() => findReleaseArtifact(artifactDirectory, platform, directoryArtifact), /is not a file/);
    }
    if (process.platform === 'darwin') {
      const distRoot = path.join(temporaryRoot, 'mounted-dist');
      const mountedRoot = path.join(temporaryRoot, 'private-mounted-app');
      const artifactPath = path.join(distRoot, `Example App-${releaseVersion}.dmg`);
      const outputDirectory = path.join(temporaryRoot, 'rejected-output');
      fs.mkdirSync(distRoot);
      fs.mkdirSync(outputDirectory);
      fs.writeFileSync(artifactPath, 'synthetic dmg');
      for (const root of [distRoot, mountedRoot]) {
        const resources = path.join(root, 'Contents', 'Resources');
        fs.mkdirSync(path.join(resources, 'codex-runtime'), { recursive: true });
        fs.writeFileSync(
          path.join(resources, 'codex-runtime', 'install-receipt.json'),
          JSON.stringify({ target: `${process.platform}-${process.arch}` }),
        );
      }
      await assert.rejects(
        verifyReleasePackage({ dist: distRoot, artifact: artifactPath, output: outputDirectory }, async (stagedFile, inspect) => {
          assert.notStrictEqual(stagedFile, artifactPath);
          assert.deepStrictEqual(fs.readFileSync(stagedFile), fs.readFileSync(artifactPath));
          return inspect(mountedRoot);
        }),
        error => {
          assert.strictEqual(error.code, 'ENOENT');
          assert.strictEqual(error.path, path.join(mountedRoot, 'Contents', 'Resources', 'release-public-config.json'));
          return true;
        },
      );
      assert.deepStrictEqual(fs.readdirSync(outputDirectory), []);
    }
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
  // Keep these expectations independent of the producer's naming helper.
  const artifactNames = {
    'darwin-arm64': `MultiAgentNovelAssistant-${releaseVersion}-darwin-arm64.dmg`,
    'win32-x64': `MultiAgentNovelAssistant-${releaseVersion}-win32-x64.exe`,
    'win32-arm64': `MultiAgentNovelAssistant-${releaseVersion}-win32-arm64.exe`,
    'linux-x64': `MultiAgentNovelAssistant-${releaseVersion}-linux-x64.AppImage`,
    'linux-arm64': `MultiAgentNovelAssistant-${releaseVersion}-linux-arm64.AppImage`,
  };
  assert.deepEqual(Object.keys(artifactNames).sort(), [...EXPECTED_TARGETS].sort());
  const originals = new Map();
  const artifactBytes = new Map();
  const write = (target, receipt) => fs.writeFileSync(
    path.join(input, `verification-receipt-${target}.json`), JSON.stringify(receipt));
  const restoreInput = () => {
    fs.rmSync(input, { recursive: true, force: true });
    fs.mkdirSync(input, { recursive: true });
    for (const target of EXPECTED_TARGETS) {
      const receipt = originals.get(target);
      fs.writeFileSync(path.join(input, receipt.artifactName), artifactBytes.get(target));
      write(target, structuredClone(receipt));
    }
    fs.rmSync(rejected, { force: true });
  };
  const renameArtifact = (target, artifactName) => {
    const receipt = structuredClone(originals.get(target));
    fs.renameSync(path.join(input, receipt.artifactName), path.join(input, artifactName));
    receipt.artifactName = artifactName;
    write(target, receipt);
  };
  const rejectLayout = async (label, mutate, reason) => {
    try {
      await mutate();
      await assert.rejects(aggregate({ input, output: rejected }), reason, label);
      assert.equal(fs.existsSync(rejected), false, label);
    } finally {
      restoreInput();
    }
  };
  try {
    fs.mkdirSync(input, { recursive: true });
    for (const target of EXPECTED_TARGETS) {
      const [platform, arch] = target.split('-');
      const artifactName = artifactNames[target];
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
      artifactBytes.set(target, bytes);
      write(target, receipt);
    }
    fs.writeFileSync(path.join(input, 'README.txt'), 'release support notes');
    const manifest = await aggregate({ input, output });
    assert.equal(manifest.receipts.length, EXPECTED_TARGETS.length);
    assert.deepEqual(manifest.receipts.map((receipt) => receipt.target).sort(), [...EXPECTED_TARGETS].sort());
    for (const receipt of manifest.receipts) {
      assert.equal(receipt.artifactName, artifactNames[receipt.target]);
    }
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

    const nameReason = { message: /artifact name is not the canonical release name/u };
    const setReason = { message: /publishable artifact set does not match the verified receipts/u };
    const hashReason = { message: /artifact hash mismatch/u };
    const previousVersion = releaseVersion === '0.0.0' ? '0.0.1' : '0.0.0';
    await rejectLayout('swapped artifact names and hashes must not authenticate targets', () => {
      const x64 = structuredClone(originals.get('win32-x64'));
      const arm64 = structuredClone(originals.get('win32-arm64'));
      [arm64.artifactName, x64.artifactName] = [x64.artifactName, arm64.artifactName];
      [arm64.artifactSha256, x64.artifactSha256] = [x64.artifactSha256, arm64.artifactSha256];
      write('win32-arm64', arm64);
      write('win32-x64', x64);
    }, nameReason);
    await rejectLayout('matching bytes under another architecture must fail', () => {
      renameArtifact('linux-x64', `MultiAgentNovelAssistant-${releaseVersion}-linux-ia32.AppImage`);
    }, nameReason);
    await rejectLayout('changed bytes under a genuine canonical name must fail', () => {
      fs.writeFileSync(path.join(input, artifactNames['linux-x64']), 'changed artifact bytes');
    }, hashReason);
    await rejectLayout('a complete previous release must fail the current version check', () => {
      for (const target of EXPECTED_TARGETS) {
        const previousName = artifactNames[target].replace(`-${releaseVersion}-`, `-${previousVersion}-`);
        renameArtifact(target, previousName);
      }
    }, nameReason);
    await rejectLayout('one stale release member must fail when every other member is current', () => {
      const previousName = artifactNames['linux-arm64'].replace(`-${releaseVersion}-`, `-${previousVersion}-`);
      renameArtifact('linux-arm64', previousName);
    }, nameReason);
    const renamedCases = [
      ['arbitrary matching artifact name', 'darwin-arm64', 'synthetic-artifact-darwin-arm64.bin'],
      ['wrong artifact name case', 'darwin-arm64', artifactNames['darwin-arm64'].replace(/^MultiAgentNovelAssistant/, 'multiagentnovelassistant')],
      ['wrong artifact extension', 'win32-x64', artifactNames['win32-x64'].replace(/\.exe$/, '.zip')],
    ];
    for (const [label, target, artifactName] of renamedCases) {
      await rejectLayout(label, () => renameArtifact(target, artifactName), nameReason);
    }
    await rejectLayout('an unreceipted prefixed release output must fail', () => {
      fs.writeFileSync(path.join(input, `MultiAgentNovelAssistant-${releaseVersion}-linux-unreceipted.AppImage`), 'extra');
    }, setReason);
    await rejectLayout('a changed duplicate in another directory must still fail', () => {
      const duplicateDir = path.join(input, 'duplicate');
      fs.mkdirSync(duplicateDir);
      fs.writeFileSync(path.join(duplicateDir, artifactNames['darwin-arm64']), 'changed duplicate bytes');
    }, { message: /duplicate publishable artifact name/u });
    await rejectLayout('physically swapped receipt filenames must fail', () => {
      const arm64 = path.join(input, 'verification-receipt-win32-arm64.json');
      const x64 = path.join(input, 'verification-receipt-win32-x64.json');
      const temporary = path.join(input, 'receipt-swap.tmp');
      fs.renameSync(arm64, temporary);
      fs.renameSync(x64, arm64);
      fs.renameSync(temporary, x64);
    }, { message: /receipt filename must match its embedded target/u });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function verifyMountedDmgLifecycleRegression() {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'];
  const listenerCounts = () => signals.map((signal) => process.listenerCount(signal));
  const baseline = listenerCounts();
  const cases = [
    {},
    { verifyError: new Error('verification failed') },
    { detachFailures: 1 },
    { attachError: new Error('attach failed') },
    { detachFailures: 2 },
  ];

  for (const testCase of cases) {
    const calls = [];
    let mountpoint;
    let callbacks = 0;
    const runner = (command, argv, options) => {
      calls.push({ command, argv, options });
      if (argv[0] === 'attach') {
        mountpoint = argv[argv.indexOf('-mountpoint') + 1];
        if (testCase.attachError) throw testCase.attachError;
      }
      const detaches = calls.filter((call) => call.argv[0] === 'detach').length;
      if (detaches && detaches <= (testCase.detachFailures || 0)) {
        throw new Error(`detach ${detaches} failed`);
      }
    };
    let value;
    let error;
    try {
      value = await withMountedDmg('fixture.dmg', async (privateMountpoint) => {
        callbacks += 1;
        assert.equal(calls.length, 1);
        assert.equal(privateMountpoint, mountpoint);
        assert(fs.statSync(privateMountpoint).isDirectory());
        if (testCase.verifyError) throw testCase.verifyError;
        return 'ordinary string result';
      }, runner);
    } catch (caught) {
      error = caught;
    }

    const staging = path.dirname(mountpoint);
    const attach = calls[0];
    assert.equal(attach.command, '/usr/bin/hdiutil');
    assert.deepEqual(attach.argv, [
      'attach', '-readonly', '-nobrowse', '-noautoopen', '-stdinpass', '-mountpoint', mountpoint,
      path.resolve('fixture.dmg'),
    ]);
    assert.equal(attach.options.input, '');
    assert.equal(path.dirname(staging), os.tmpdir());
    const detaches = calls.filter((call) => call.argv[0] === 'detach');
    if (testCase.attachError) {
      assert.equal(error, testCase.attachError);
      assert.equal(callbacks, 0);
      assert.equal(detaches.length, 0);
    } else {
      assert.equal(callbacks, 1);
      assert.equal(detaches[0].command, '/usr/bin/hdiutil');
      assert.deepEqual(detaches[0].argv, ['detach', mountpoint]);
      if (testCase.verifyError) assert.equal(error, testCase.verifyError);
      else if (testCase.detachFailures === 2) {
        assert(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
      } else {
        assert.ifError(error);
        assert.equal(value, 'ordinary string result');
      }
      if (testCase.detachFailures) {
        assert.equal(detaches.length, 2);
        assert.deepEqual(detaches[1].argv, ['detach', mountpoint, '-force']);
      }
    }
    if (testCase.detachFailures === 2) {
      assert.deepEqual(fs.readdirSync(staging), ['payload']);
      assert.deepEqual(fs.readdirSync(mountpoint), []);
      fs.rmdirSync(mountpoint);
      fs.rmdirSync(staging);
    } else {
      assert.equal(fs.existsSync(mountpoint), false);
      assert.equal(fs.existsSync(staging), false);
    }
    assert.deepEqual(listenerCounts(), baseline);
  }
}

function writeRuntimeReceiptFixture(root, contents) {
  const receipt = path.join(root, 'resources', 'codex-runtime', 'install-receipt.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.writeFileSync(receipt, contents);
  return receipt;
}

async function verifyLinuxAppImageExtractionRegression() {
  if (process.platform === 'win32') return;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-appimage-extraction-'));
  const distRoot = path.join(temporaryRoot, 'dist');
  const artifactPath = path.join(distRoot, 'fixture.AppImage');
  try {
    fs.mkdirSync(distRoot);
    const adjacentReceipt = writeRuntimeReceiptFixture(distRoot, JSON.stringify({ marker: 'adjacent' }));
    fs.writeFileSync(artifactPath, 'fixture', { mode: 0o755 });
    const nonExecutable = path.join(distRoot, 'non-executable.AppImage');
    fs.writeFileSync(nonExecutable, 'fixture', { mode: 0o644 });
    let called = false;
    const unexpectedCall = () => { called = true; };
    await assert.rejects(verifyLinuxAppImage(nonExecutable, unexpectedCall, unexpectedCall));
    assert.strictEqual(called, false);

    let privateTemp;
    let extractedReceipt;
    const value = await verifyLinuxAppImage(artifactPath, async (extractedRoot) => {
      assert.strictEqual(extractedRoot, path.join(privateTemp, 'squashfs-root'));
      assert.strictEqual(JSON.parse(fs.readFileSync(extractedReceipt, 'utf8')).marker, 'image');
      assert.strictEqual(JSON.parse(fs.readFileSync(adjacentReceipt, 'utf8')).marker, 'adjacent');
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(fs.existsSync(extractedReceipt), true);
      return 'verified';
    }, (command, argv, options) => {
      assert.strictEqual(command, artifactPath);
      assert.deepStrictEqual(argv, ['--appimage-extract']);
      privateTemp = options.cwd;
      assert.notStrictEqual(privateTemp, distRoot);
      assert.deepStrictEqual(fs.readdirSync(privateTemp), []);
      extractedReceipt = writeRuntimeReceiptFixture(
        path.join(privateTemp, 'squashfs-root'),
        JSON.stringify({ marker: 'image' }),
      );
    });
    assert.strictEqual(value, 'verified');
    assert.strictEqual(fs.existsSync(privateTemp), false);

    const extractionError = new Error('extraction failed');
    let extractionTemp;
    await assert.rejects(verifyLinuxAppImage(artifactPath, async () => {
      assert.fail('verifier ran after extraction failure');
    }, (command, argv, options) => {
      extractionTemp = options.cwd;
      throw extractionError;
    }), error => error === extractionError);
    assert.strictEqual(fs.existsSync(extractionTemp), false);

    const verifierError = new Error('verifier failed');
    let verifierTemp;
    await assert.rejects(verifyLinuxAppImage(artifactPath, async () => {
      throw verifierError;
    }, (command, argv, options) => {
      verifierTemp = options.cwd;
      fs.mkdirSync(path.join(verifierTemp, 'squashfs-root'));
    }), error => error === verifierError);
    assert.strictEqual(fs.existsSync(verifierTemp), false);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

async function verifyLinuxReleaseRoutingRegression() {
  if (process.platform !== 'linux') return;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-linux-release-route-'));
  try {
    const distRoot = path.join(temporaryRoot, 'dist');
    const outputDirectory = path.join(temporaryRoot, 'output');
    const artifactPath = path.join(distRoot, `Example App-${releaseVersion}.AppImage`);
    const stagedPathFile = path.join(temporaryRoot, 'staged-path');
    fs.mkdirSync(distRoot);
    fs.mkdirSync(outputDirectory);

    // This inert protocol fixture never launches an application or sidecar.
    const imageReceipt = JSON.stringify({ target: `linux-${process.arch}` });
    fs.writeFileSync(artifactPath, `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
if (process.argv.length !== 3 || process.argv[2] !== '--appimage-extract') process.exit(2);
const staged = process.argv[1];
fs.writeFileSync(${JSON.stringify(stagedPathFile)}, staged);
const original = fs.readFileSync(${JSON.stringify(artifactPath)});
if (!fs.readFileSync(staged).equals(original)) process.exit(3);
const root = path.join(process.cwd(), 'squashfs-root');
fs.mkdirSync(path.join(root, 'resources/codex-runtime'), { recursive: true });
fs.writeFileSync(path.join(root, 'resources/codex-runtime/install-receipt.json'), ${JSON.stringify(imageReceipt)});
`, { mode: 0o755 });

    writeRuntimeReceiptFixture(distRoot, imageReceipt);
    fs.writeFileSync(path.join(distRoot, 'resources', 'release-public-config.json'), '{"malformed":');
    let extractedRoot;
    await assert.rejects(
      verifyReleasePackage({ dist: distRoot, artifact: artifactPath, output: outputDirectory }),
      error => {
        if (error.code !== 'ENOENT' || typeof error.path !== 'string') {
          return false;
        }
        extractedRoot = path.dirname(path.dirname(error.path));
        return path.basename(extractedRoot) === 'squashfs-root'
          && error.path === path.join(extractedRoot, 'resources', 'release-public-config.json');
      },
    );
    const stagedArtifact = fs.readFileSync(stagedPathFile, 'utf8');
    assert.notStrictEqual(stagedArtifact, artifactPath);
    assert.notStrictEqual(extractedRoot, distRoot);
    assert.strictEqual(fs.existsSync(stagedArtifact), false);
    assert.strictEqual(fs.existsSync(extractedRoot), false);
    assert.deepStrictEqual(fs.readdirSync(outputDirectory), []);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

async function run() {
  verifyReasoningRedactionRegression();
  await verifyMountedDmgLifecycleRegression();
  await verifyLinuxAppImageExtractionRegression();
  await verifyLinuxReleaseRoutingRegression();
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
