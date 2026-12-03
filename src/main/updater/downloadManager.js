'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { paths } = require('../store/paths');
const { releaseArtifactName, releaseArtifactNames } = require('../release/artifactName');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function isAllowedDownloadHost(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

// Releases without checksum assets keep the existing size-based contract. A
// declared checksum is required to be readable and well formed.
async function fetchExpectedSha256(release, assetName) {
  const checksumAsset = release.assets?.find((a) => a.name === `${assetName}.sha256`);
  if (!checksumAsset) return null;
  if (!isAllowedDownloadHost(checksumAsset.browser_download_url || '')) {
    throw new Error('安装包校验和地址不是可信的发布源');
  }
  let text;
  try {
    text = await downloadText(checksumAsset.browser_download_url);
  } catch (error) {
    throw new Error(`安装包校验和获取失败：${error.message}`, { cause: error });
  }
  const match = /^([a-f0-9]{64})(?:\s+[*]?[^\r\n]*)?$/iu.exec(String(text).trim());
  if (!match) throw new Error('安装包校验和文件损坏，请重试');
  return match[1].toLowerCase();
}

function downloadText(url, redirectsLeft = 2) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'MultiAgentNovelAssistant-updater' } }, (res) => {
      if ((res.statusCode === 301 || res.statusCode === 302) && redirectsLeft > 0 && res.headers.location && isAllowedDownloadHost(res.headers.location)) {
        res.resume();
        req.setTimeout(0);
        resolve(downloadText(res.headers.location, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Unexpected response status ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('Download timeout')); });
  });
}

function streamToFile(url, filePath, redirectsLeft = 2) {
  return new Promise((resolve, reject) => {
    const fail = reject;
    const req = https.get(url, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        const loc = res.headers.location;
        res.resume();
        req.setTimeout(0);
        if (!loc || redirectsLeft <= 0 || !isAllowedDownloadHost(loc)) {
          fail(new Error('Redirect target is not a trusted release host'));
          return;
        }
        resolve(streamToFile(loc, filePath, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        fail(new Error(`Unexpected response status ${res.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(filePath, { flags: 'wx' });
      file.on('error', fail);
      res.on('error', fail);
      res.pipe(file);
      file.on('finish', () => { file.close(() => resolve()); });
    });
    req.on('error', fail);
    req.setTimeout(120000, () => { req.destroy(new Error('Download timeout')); });
  });
}

function selectUpdateAsset(release, version, platform = process.platform, arch = process.arch) {
  const [canonicalName, legacyName] = releaseArtifactNames(platform, arch, version);
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const canonicalMatches = assets.filter((asset) => asset.name === canonicalName);
  if (canonicalMatches.length > 1) {
    throw new Error(`无法唯一确定适用于当前平台 (${platform}-${arch}) 版本 ${version} 的安装包`);
  }
  if (canonicalMatches.length === 1) return canonicalMatches[0];

  const legacyMatches = legacyName ? assets.filter((asset) => asset.name === legacyName) : [];
  if (legacyMatches.length === 1) return legacyMatches[0];
  if (legacyMatches.length > 1) {
    throw new Error(`无法唯一确定适用于当前平台 (${platform}-${arch}) 版本 ${version} 的安装包`);
  }
  throw new Error(`未找到适用于当前平台 (${platform}-${arch}) 版本 ${version} 的安装包`);
}

async function downloadUpdate(release, version) {
  const asset = selectUpdateAsset(release, version);
  if (!isAllowedDownloadHost(asset.browser_download_url || '')) {
    throw new Error('安装包下载地址不是可信的发布源');
  }

  const updateDir = ensureDir(path.join(paths().root, 'updates'));
  const fileName = releaseArtifactName(process.platform, process.arch, version);
  const filePath = path.join(updateDir, fileName);
  const expectedSize = Number(asset.size) || 0;
  const expectedSha256 = await fetchExpectedSha256(release, asset.name);

  const verifyFile = async (candidatePath) => {
    const stat = fs.statSync(candidatePath);
    if (expectedSize && stat.size !== expectedSize) return false;
    if (expectedSha256) {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(candidatePath)).digest('hex');
      if (actual !== expectedSha256) return false;
    }
    return stat.size > 0;
  };

  // Skip the download only when the cached file passes integrity checks; a
  // partial leftover from a crashed download must never be treated as complete.
  if (fs.existsSync(filePath) && await verifyFile(filePath)) {
    return { downloaded: true, filePath, skipped: true };
  }

  const temporaryPath = path.join(
    updateDir,
    `.${fileName}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );
  try {
    await streamToFile(asset.browser_download_url, temporaryPath);
    if (!await verifyFile(temporaryPath)) {
      throw new Error('下载的安装包完整性校验失败，请重试');
    }
    fs.renameSync(temporaryPath, filePath);
    return { downloaded: true, filePath };
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

module.exports = { downloadUpdate, selectUpdateAsset };
