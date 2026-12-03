'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

const { downloadUpdate, selectUpdateAsset } = require('../src/main/updater/downloadManager');
const { releaseArtifactName } = require('../src/main/release/artifactName');

const VERSION = '1.2.3';
const CANONICAL_NAMES = Object.freeze({
  darwin: {
    x64: `MultiAgentNovelAssistant-${VERSION}-darwin-x64.dmg`,
    arm64: `MultiAgentNovelAssistant-${VERSION}-darwin-arm64.dmg`,
  },
  win32: {
    x64: `MultiAgentNovelAssistant-${VERSION}-win32-x64.exe`,
    arm64: `MultiAgentNovelAssistant-${VERSION}-win32-arm64.exe`,
  },
  linux: {
    x64: `MultiAgentNovelAssistant-${VERSION}-linux-x64.AppImage`,
    arm64: `MultiAgentNovelAssistant-${VERSION}-linux-arm64.AppImage`,
  },
});
const LEGACY_NAMES = Object.freeze({
  darwin: {
    x64: `MultiAgentNovelAssistant-${VERSION}.dmg`,
    arm64: `MultiAgentNovelAssistant-${VERSION}-arm64.dmg`,
  },
  win32: {
    x64: `MultiAgentNovelAssistant Setup ${VERSION}.exe`,
  },
  linux: {
    x64: `MultiAgentNovelAssistant-${VERSION}.AppImage`,
    arm64: `MultiAgentNovelAssistant-${VERSION}-arm64.AppImage`,
  },
});

function asset(name, contents = name) {
  return {
    name,
    size: Buffer.byteLength(contents),
    browser_download_url: `https://github.com/WZ-123/MultiAgentNovelAssistant/releases/download/v${VERSION}/${encodeURIComponent(name)}`,
    contents: Buffer.from(contents),
  };
}

async function withDownloads(assets, cachedFiles, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-updater-download-'));
  const updateDir = path.join(root, 'updates');
  fs.mkdirSync(updateDir, { recursive: true });
  for (const [name, contents] of Object.entries(cachedFiles)) {
    fs.writeFileSync(path.join(updateDir, name), contents);
  }

  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  const previousGet = https.get;
  const requests = [];
  process.env.MANA_USER_DATA_ROOT = root;
  https.get = (url, options, callback) => {
    const respond = typeof options === 'function' ? options : callback;
    requests.push(url);
    const selected = assets.find((candidate) => candidate.browser_download_url === url);
    const response = Readable.from([selected?.contents || Buffer.from('not found')]);
    response.statusCode = selected ? 200 : 404;
    response.headers = {};
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.destroy = (error) => {
      if (error) queueMicrotask(() => request.emit('error', error));
    };
    queueMicrotask(() => respond(response));
    return request;
  };

  try {
    await run({ root, updateDir, requests });
  } finally {
    https.get = previousGet;
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('release naming accepts an explicit target version instead of the installed version', () => {
  assert.equal(
    releaseArtifactName('darwin', 'arm64', VERSION),
    `MultiAgentNovelAssistant-${VERSION}-darwin-arm64.dmg`,
  );
});

test('asset selection is independent of order and never substitutes the installed version', () => {
  assert.equal(typeof selectUpdateAsset, 'function');
  for (const [platform, architectures] of Object.entries(CANONICAL_NAMES)) {
    const correctName = architectures.arm64;
    const wrongName = architectures.x64;
    const selected = selectUpdateAsset({ assets: [asset(wrongName), asset(correctName)] }, VERSION, platform, 'arm64');
    assert.equal(selected.name, correctName, `${platform}-arm64 must ignore the reversed x64 asset`);
  }

  const installedName = CANONICAL_NAMES.darwin.arm64.replace(VERSION, require('../package.json').version);
  const targetName = CANONICAL_NAMES.darwin.arm64;
  const selected = selectUpdateAsset({ assets: [asset(installedName), asset(targetName)] }, VERSION, 'darwin', 'arm64');
  assert.equal(selected.name, targetName);
});

test('only evidenced legacy names are compatible, canonical wins, and ambiguity fails closed', () => {
  assert.equal(typeof selectUpdateAsset, 'function');
  for (const [platform, architectures] of Object.entries(LEGACY_NAMES)) {
    for (const [arch, legacyName] of Object.entries(architectures)) {
      const selected = selectUpdateAsset({ assets: [asset(legacyName)] }, VERSION, platform, arch);
      assert.equal(selected.name, legacyName, `${platform}-${arch} legacy default name must remain downloadable`);

      const canonicalName = CANONICAL_NAMES[platform][arch];
      const preferred = selectUpdateAsset({ assets: [asset(legacyName), asset(canonicalName)] }, VERSION, platform, arch);
      assert.equal(preferred.name, canonicalName);
    }
  }

  assert.throws(
    () => selectUpdateAsset({ assets: [asset(`MultiAgentNovelAssistant-${VERSION}-unidentified.dmg`)] }, VERSION, 'darwin', 'arm64'),
    /未找到适用于当前平台/u,
  );
  for (const legacyName of [
    `MultiAgentNovelAssistant Setup ${VERSION}.exe`,
    `MultiAgentNovelAssistant Setup ${VERSION}-arm64.exe`,
  ]) {
    assert.throws(
      () => selectUpdateAsset({ assets: [asset(legacyName)] }, VERSION, 'win32', 'arm64'),
      /未找到适用于当前平台/u,
      'an old Windows filename cannot prove that its bytes are arm64',
    );
  }
  const canonicalName = CANONICAL_NAMES.darwin.arm64;
  assert.throws(
    () => selectUpdateAsset({ assets: [asset(canonicalName), asset(canonicalName)] }, VERSION, 'darwin', 'arm64'),
    /无法唯一确定/u,
  );
});

test('download writes the reversed-order target to its canonical architecture-specific cache path', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const wrongArch = process.arch === 'x64' ? 'arm64' : 'x64';
  const wrong = asset(CANONICAL_NAMES[process.platform][wrongArch], 'WRONG');
  const correct = asset(canonical, 'RIGHT');

  await withDownloads([wrong, correct], {}, async ({ requests }) => {
    const result = await downloadUpdate({ assets: [wrong, correct] }, VERSION);
    assert.equal(path.basename(result.filePath), canonical);
    assert.equal(fs.readFileSync(result.filePath, 'utf8'), 'RIGHT');
    assert.deepEqual(requests, [correct.browser_download_url]);
  });
});

test('legacy downloads also use the canonical target cache path', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  const legacy = LEGACY_NAMES[process.platform]?.[process.arch];
  if (!canonical || !legacy) return;
  const legacyAsset = asset(legacy, 'RIGHT');

  await withDownloads([legacyAsset], {}, async ({ requests }) => {
    const result = await downloadUpdate({ assets: [legacyAsset] }, VERSION);
    assert.equal(path.basename(result.filePath), canonical);
    assert.equal(fs.readFileSync(result.filePath, 'utf8'), 'RIGHT');
    assert.deepEqual(requests, [legacyAsset.browser_download_url]);
  });
});

test('a same-size file in the old shared cache path cannot satisfy another architecture', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const extension = path.extname(canonical);
  const oldSharedName = `MultiAgentNovelAssistant-${VERSION}${extension}`;
  const correct = asset(canonical, 'RIGHT');

  await withDownloads([correct], { [oldSharedName]: 'OTHER' }, async ({ requests }) => {
    const result = await downloadUpdate({ assets: [correct] }, VERSION);
    assert.notEqual(result.skipped, true);
    assert.equal(path.basename(result.filePath), canonical);
    assert.equal(fs.readFileSync(result.filePath, 'utf8'), 'RIGHT');
    assert.deepEqual(requests, [correct.browser_download_url]);
  });
});

test('a verified canonical cache entry skips the network', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'RIGHT');

  await withDownloads([correct], { [canonical]: 'RIGHT' }, async ({ requests }) => {
    const result = await downloadUpdate({ assets: [correct] }, VERSION);
    assert.equal(result.skipped, true);
    assert.equal(path.basename(result.filePath), canonical);
    assert.deepEqual(requests, []);
  });
});

test('a failed concurrent download cannot damage a successfully published package', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'RIGHT');

  await withDownloads([correct], {}, async ({ updateDir }) => {
    const syntheticGet = https.get;
    let failFirstRequest;
    let markFirstRequested;
    const firstRequested = new Promise((resolve) => { markFirstRequested = resolve; });
    https.get = (url, options, callback) => {
      const respond = typeof options === 'function' ? options : callback;
      if (url === correct.browser_download_url && !failFirstRequest) {
        const request = new EventEmitter();
        request.setTimeout = () => request;
        request.destroy = (error) => {
          if (error) queueMicrotask(() => request.emit('error', error));
        };
        failFirstRequest = () => {
          const response = Readable.from([Buffer.from('BROKEN')]);
          response.statusCode = 200;
          response.headers = {};
          respond(response);
        };
        markFirstRequested();
        return request;
      }
      return syntheticGet(url, options, callback);
    };

    const failed = downloadUpdate({ assets: [correct] }, VERSION);
    await firstRequested;
    const succeeded = await downloadUpdate({ assets: [correct] }, VERSION);
    assert.equal(fs.readFileSync(succeeded.filePath, 'utf8'), 'RIGHT');

    failFirstRequest();
    await assert.rejects(failed, /完整性校验失败/u);
    assert.equal(fs.readFileSync(path.join(updateDir, canonical), 'utf8'), 'RIGHT');

    const retry = await downloadUpdate({ assets: [correct] }, VERSION);
    assert.equal(retry.skipped, true);
    assert.equal(fs.readFileSync(retry.filePath, 'utf8'), 'RIGHT');
    assert.deepEqual(fs.readdirSync(updateDir), [canonical]);
  });
});

test('a failed replacement preserves the previous package and can be retried', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'NEW GOOD');
  const checksum = asset(
    `${canonical}.sha256`,
    crypto.createHash('sha256').update('EXPECTED').digest('hex'),
  );

  await withDownloads([correct, checksum], { [canonical]: 'OLD GOOD' }, async ({ updateDir, requests }) => {
    const release = { assets: [correct, checksum] };
    await assert.rejects(downloadUpdate(release, VERSION), /完整性校验失败/u);
    assert.equal(fs.readFileSync(path.join(updateDir, canonical), 'utf8'), 'OLD GOOD');

    checksum.contents = Buffer.from(crypto.createHash('sha256').update(correct.contents).digest('hex'));
    const retry = await downloadUpdate(release, VERSION);
    assert.notEqual(retry.skipped, true);
    assert.equal(fs.readFileSync(retry.filePath, 'utf8'), 'NEW GOOD');
    assert.equal(requests.filter((url) => url === correct.browser_download_url).length, 2);
  });
});

test('an unreadable declared checksum fails before downloading the package', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'RIGHT');
  const checksum = asset(`${canonical}.sha256`, 'not served');

  await withDownloads([correct], {}, async ({ requests }) => {
    await assert.rejects(
      downloadUpdate({ assets: [correct, checksum] }, VERSION),
      /校验和/u,
    );
    assert.deepEqual(requests, [checksum.browser_download_url]);
  });
});

test('a malformed declared checksum fails instead of disabling integrity verification', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'RIGHT');
  const checksum = asset(`${canonical}.sha256`, 'not a sha256 digest');

  await withDownloads([correct, checksum], {}, async ({ requests }) => {
    await assert.rejects(
      downloadUpdate({ assets: [correct, checksum] }, VERSION),
      /校验和/u,
    );
    assert.deepEqual(requests, [checksum.browser_download_url]);
  });
});

test('a mid-stream failure closes its temporary file before cleanup and allows a retry', async () => {
  const canonical = CANONICAL_NAMES[process.platform]?.[process.arch];
  if (!canonical) return;
  const correct = asset(canonical, 'RIGHT');

  await withDownloads([correct], {}, async ({ updateDir }) => {
    const syntheticGet = https.get;
    const createWriteStream = fs.createWriteStream;
    const files = [];
    let failResponse = true;
    fs.createWriteStream = (...args) => {
      const file = createWriteStream(...args);
      files.push(file);
      return file;
    };
    https.get = (url, options, callback) => {
      if (url !== correct.browser_download_url || !failResponse) {
        return syntheticGet(url, options, callback);
      }
      failResponse = false;
      const respond = typeof options === 'function' ? options : callback;
      const response = Readable.from((async function* () {
        yield Buffer.from('PARTIAL');
        throw new Error('response interrupted');
      })());
      response.statusCode = 200;
      response.headers = {};
      const request = new EventEmitter();
      request.setTimeout = () => request;
      request.destroy = (error) => {
        if (error) queueMicrotask(() => request.emit('error', error));
      };
      queueMicrotask(() => respond(response));
      return request;
    };

    try {
      await assert.rejects(downloadUpdate({ assets: [correct] }, VERSION), /response interrupted/u);
      assert.equal(files.length, 1);
      assert.equal(files[0].closed, true, 'the destination must close before temporary-file cleanup');
      assert.deepEqual(fs.readdirSync(updateDir), []);

      const retry = await downloadUpdate({ assets: [correct] }, VERSION);
      assert.notEqual(retry.skipped, true);
      assert.equal(fs.readFileSync(retry.filePath, 'utf8'), 'RIGHT');
      assert.equal(files.length, 2);
      assert.equal(files[1].closed, true);
      assert.deepEqual(fs.readdirSync(updateDir), [canonical]);

      const cached = await downloadUpdate({ assets: [correct] }, VERSION);
      assert.equal(cached.skipped, true);
      assert.equal(fs.readFileSync(cached.filePath, 'utf8'), 'RIGHT');
      assert.equal(files.length, 2);
      assert.deepEqual(fs.readdirSync(updateDir), [canonical]);
    } finally {
      fs.createWriteStream = createWriteStream;
      for (const file of files) file.destroy();
    }
  });
});
