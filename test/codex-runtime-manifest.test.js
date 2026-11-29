'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const runtimeManifest = require.resolve('../src/main/codex-runtime/runtimeManifest');
const { readManifest } = require(runtimeManifest);
const { prepareLicense } = require('../scripts/prepare-codex-runtime');

function checkResourcePaths() {
  const resources = path.resolve('fixture', 'Resources');
  function loadAt(root) {
    const module = { exports: {} };
    require('node:vm').runInNewContext(fs.readFileSync(runtimeManifest, 'utf8'), {
      __dirname: path.join(root, 'src', 'main', 'codex-runtime'),
      module, require, process: { resourcesPath: resources },
    });
    return module.exports;
  }
  const checkout = path.resolve('fixture', 'checkout');
  const development = loadAt(checkout);
  assert.equal(development.manifestPath(), path.join(checkout, 'resources', 'codex-runtime', 'manifest.json'));
  assert.equal(development.runtimeRoot(), path.join(checkout, '.cache', 'codex-runtime', 'staging'));
  const archive = loadAt(path.join(resources, 'app.asar'));
  assert.equal(archive.runtimeRoot(), path.join(resources, 'codex-runtime'));
  assert.equal(archive.manifestPath(), path.join(resources, 'codex-runtime', 'manifest.json'));
  assert.throws(() => archive.readManifest(), { code: 'ENOENT' });
  assert.equal(archive.runtimeRoot({ root: checkout }), checkout);
}

function run() {
  checkResourcePaths();
  const manifest = readManifest();
  assert.equal(manifest.runtimeVersion, '0.166.0');
  const expected = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'];
  assert.deepEqual(Object.keys(manifest.targets).sort(), expected);
  for (const [key, target] of Object.entries(manifest.targets)) {
    assert.match(target.archive, /^codex-0\.166\.0-(?:darwin|linux|win32)-(?:arm64|x64)\.tgz$/u, key);
    assert.match(target.archiveIntegrity, /^sha512-[A-Za-z0-9+/]+=*$/u, key);
    assert.deepEqual(target.appServerArgs, ['app-server']);
    assert.equal(target.executable, target.platform === 'win32' ? 'codex.exe' : 'codex');
    assert.deepEqual(target.companions, [target.platform === 'win32' ? 'codex-code-mode-host.exe' : 'codex-code-mode-host']);
  }
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(packageJson.build.mac.binaries.includes('Contents/Resources/codex-runtime/codex'));
  assert.ok(packageJson.build.mac.binaries.includes('Contents/Resources/codex-runtime/codex-code-mode-host'));
  console.log('codex-runtime-manifest: ok');
}

function localFetchResponse(contents, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: contents == null ? null : Readable.toWeb(Readable.from([contents])),
  };
}

async function withFakeFetch(fakeFetch, check) {
  const previous = global.fetch;
  global.fetch = fakeFetch;
  try {
    await check();
  } finally {
    global.fetch = previous;
  }
}

async function checkLicensePreparation() {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-runtime-license-'));
  const licenseName = 'LICENSE.openai-codex.txt';
  const license = Buffer.from('pinned synthetic Codex license\n');
  const staleLicense = Buffer.from('stale synthetic license\n');
  const manifest = {
    runtimeVersion: '0.0.0-license-regression',
    licenseUrl: 'https://example.invalid/codex/LICENSE',
    licenseSha256: crypto.createHash('sha256').update(license).digest('hex'),
  };
  const stageLicense = (stagingRoot, contents) => {
    fs.mkdirSync(stagingRoot, { recursive: true });
    fs.writeFileSync(path.join(stagingRoot, licenseName), contents);
  };

  try {
    const cacheRoot = path.join(temporaryRoot, 'cache');
    const warmStaging = path.join(temporaryRoot, 'warm-staging');
    stageLicense(warmStaging, license);
    let unexpectedFetches = 0;
    await withFakeFetch(async () => {
      unexpectedFetches += 1;
      throw new Error('network unavailable');
    }, async () => {
      assert.deepEqual(await prepareLicense(warmStaging, cacheRoot, manifest), license);
    });
    assert.equal(unexpectedFetches, 0);

    const coldStaging = path.join(temporaryRoot, 'cold-staging');
    let coldFetches = 0;
    await withFakeFetch(async (url) => {
      assert.equal(url, manifest.licenseUrl);
      coldFetches += 1;
      return localFetchResponse(license);
    }, async () => {
      assert.deepEqual(await prepareLicense(coldStaging, cacheRoot, manifest), license);
    });
    assert.equal(coldFetches, 1);
    const cachedPath = path.join(cacheRoot, 'licenses', manifest.runtimeVersion, licenseName);
    assert.deepEqual(fs.readFileSync(cachedPath), license);

    await withFakeFetch(async () => {
      unexpectedFetches += 1;
      throw new Error('network unavailable');
    }, async () => {
      const cacheOnlyStaging = path.join(temporaryRoot, 'cache-only-staging');
      assert.deepEqual(await prepareLicense(cacheOnlyStaging, cacheRoot, manifest), license);
    });
    assert.equal(unexpectedFetches, 0);

    const failedStaging = path.join(temporaryRoot, 'failed-staging');
    stageLicense(failedStaging, staleLicense);
    const receiptPath = path.join(failedStaging, 'install-receipt.json');
    fs.writeFileSync(receiptPath, 'previous receipt\n');
    let failedFetches = 0;
    await withFakeFetch(async () => {
      failedFetches += 1;
      return localFetchResponse(null, 503);
    }, async () => {
      await assert.rejects(
        prepareLicense(failedStaging, path.join(temporaryRoot, 'failed-cache'), manifest),
        /download failed \(503\)/u,
      );
    });
    assert.ok(failedFetches > 0);
    assert.deepEqual(fs.readFileSync(path.join(failedStaging, licenseName)), staleLicense);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), 'previous receipt\n');

    const invalidCache = path.join(temporaryRoot, 'invalid-cache');
    await withFakeFetch(async () => localFetchResponse(staleLicense), async () => {
      await assert.rejects(
        prepareLicense(failedStaging, invalidCache, manifest),
        /Codex license SHA-256 mismatch/u,
      );
    });
    assert.deepEqual(fs.readFileSync(path.join(failedStaging, licenseName)), staleLicense);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), 'previous receipt\n');
    assert.equal(fs.existsSync(path.join(invalidCache, 'licenses', manifest.runtimeVersion, licenseName)), false);

    if (process.platform !== 'freebsd') {
      const readErrorStaging = path.join(temporaryRoot, 'read-error-staging');
      fs.mkdirSync(path.join(readErrorStaging, licenseName), { recursive: true });
      let readErrorFetches = 0;
      await withFakeFetch(async () => {
        readErrorFetches += 1;
        return localFetchResponse(license);
      }, async () => {
        await assert.rejects(
          prepareLicense(readErrorStaging, path.join(temporaryRoot, 'read-error-cache'), manifest),
          (error) => error.code === 'EISDIR',
        );
      });
      assert.equal(readErrorFetches, 0);
    }
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run();
  checkLicensePreparation().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
module.exports = { run };
