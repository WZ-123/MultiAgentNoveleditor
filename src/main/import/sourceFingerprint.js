const crypto = require('node:crypto');
const fs = require('node:fs');
const { jsonDigest } = require('../jsonDigest');

const VERSION = 'novel-import-source-v2';
const HEX64 = /^[a-f0-9]{64}$/;
const receiptKey = crypto.randomBytes(32);

function isSourceFingerprint(value) {
  return typeof value === 'string' && value.startsWith(`${VERSION}:`)
    && HEX64.test(value.slice(VERSION.length + 1));
}

function fingerprintPairs(filePaths, hashes) {
  if (!Array.isArray(filePaths) || !filePaths.length || !Array.isArray(hashes)
    || hashes.length !== filePaths.length) return '';
  const pairs = filePaths.map((filePath, index) => [filePath, hashes[index]]);
  if (pairs.some(([filePath, hash]) => typeof filePath !== 'string' || !HEX64.test(hash))) return '';
  return `${VERSION}:${jsonDigest(pairs)}`;
}

function receiptFor(fingerprint, filePaths, parsed) {
  const metadata = { ...parsed.metadata };
  delete metadata.sourceCapture;
  const payload = JSON.stringify([fingerprint, filePaths, parsed.chapters, metadata]);
  return crypto.createHmac('sha256', receiptKey).update(payload).digest('hex');
}

function captureParsed(filePaths, orderedPerFileHashes, parsed) {
  const fingerprint = fingerprintPairs(filePaths, orderedPerFileHashes);
  if (!fingerprint) return parsed;
  const sourceCapture = { fingerprint, receipt: receiptFor(fingerprint, filePaths, parsed) };
  return { chapters: parsed.chapters, metadata: { ...parsed.metadata, sourceCapture } };
}

function trustedFingerprint(filePaths, parsed) {
  const capture = parsed?.metadata?.sourceCapture;
  if (!Array.isArray(filePaths) || !filePaths.length || !capture
    || !isSourceFingerprint(capture.fingerprint) || typeof capture.receipt !== 'string'
    || !HEX64.test(capture.receipt)) return '';
  try {
    const expected = Buffer.from(receiptFor(capture.fingerprint, filePaths, parsed), 'hex');
    const supplied = Buffer.from(capture.receipt, 'hex');
    return crypto.timingSafeEqual(expected, supplied) ? capture.fingerprint : '';
  } catch { return ''; }
}

async function fingerprintFiles(filePaths) {
  if (!Array.isArray(filePaths) || !filePaths.length) return '';
  const hashes = [];
  try {
    for (const filePath of filePaths) {
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
      hashes.push(hash.digest('hex'));
    }
  } catch { return ''; }
  return fingerprintPairs(filePaths, hashes);
}

module.exports = { captureParsed, trustedFingerprint, isSourceFingerprint, fingerprintFiles };
