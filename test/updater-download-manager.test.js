'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

const { downloadUpdate, selectUpdateAsset } = require('../src/main/updater/downloadManager');
const { releaseArtifactName } = require('../scripts/release-artifact-name');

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
    arm64: `MultiAgentNovelAssistant Setup ${VERSION}-arm64.exe`,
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
