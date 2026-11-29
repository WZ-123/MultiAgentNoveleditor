'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { assessMacSignature } = require('../scripts/verify-packaged-codex-runtime');
const { assessDeepSignature } = require('../scripts/verify-release-package');
const { verifyAsar, verifyAsarFileList } = require('../scripts/verify-package');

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
  await asar.createPackage(source, appAsar);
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

async function run() {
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
