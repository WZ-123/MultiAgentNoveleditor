'use strict';

const { createSerialQueue } = require('./serialQueue');
const { strictCloneJson } = require('../../domain/json.mjs');

const { paths } = require('./paths');
const { readJson, writeJson } = require('./jsonStore');

const SCHEMA_VERSION = 7;
const DEFAULT_LAN_REMOTE_CONFIG = { enabled: false, port: 8788 };
const DEFAULT_APP_CONFIG = {
  schemaVersion: SCHEMA_VERSION,
  language: 'system',
  recents: [],
  lastNovelId: null,
  lastNovelDir: null,
  storageQuota: { chatHistoryMaxMB: 200, offlineLogMaxMB: 100 },
  searchEngine: 'auto',
  enrichmentConcurrency: 10,
  feishuSync: { enabled: true, endpointProfile: 'release-public-config' },
  license: { secretMigrationVersion: 2, lastAuthStatus: '', lastAuthAt: 0 },
  updater: { skipVersion: '', autoDownload: false, lastCheckAt: '' },
  lanRemote: DEFAULT_LAN_REMOTE_CONFIG,
};

function normalizeLanRemote(value) {
  const source = value && typeof value === 'object' ? value : {};
  const rawPort = Number(source.port);
  return { enabled: source.enabled === true, port: Number.isFinite(rawPort) ? Math.min(65535, Math.max(1024, Math.trunc(rawPort))) : 8788 };
}
function normalizeLicense(value) {
  return {
    secretMigrationVersion: Math.max(0, Number(value?.secretMigrationVersion) || 0),
    lastAuthStatus: typeof value?.lastAuthStatus === 'string' ? value.lastAuthStatus.slice(0, 64) : '',
    // Wall-clock timestamp (ms) of the last successful verification. Used to
    // detect system-clock rollback against the offline lease window.
    lastAuthAt: Math.max(0, Number(value?.lastAuthAt) || 0),
  };
}
function normalizeFeishuSync(value) {
  const source = value && typeof value === 'object' ? value : {};
  // Direct Feishu app credentials (appId/appSecret/appToken/tableId) belonged
  // to the retired direct-sync path and must never persist in app-config.json;
  // credentials live in the secrets store only.
  return {
    enabled: source.enabled !== false,
    endpointProfile: 'release-public-config',
    relayUrl: typeof source.relayUrl === 'string' ? source.relayUrl : '',
    relayApiKey: typeof source.relayApiKey === 'string' ? source.relayApiKey : '',
  };
}
function normalize(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    ...DEFAULT_APP_CONFIG,
    language: source.language || DEFAULT_APP_CONFIG.language,
    recents: Array.isArray(source.recents) ? source.recents : [],
    lastNovelId: source.lastNovelId || null,
    lastNovelDir: source.lastNovelDir || null,
    storageQuota: { ...DEFAULT_APP_CONFIG.storageQuota, ...(source.storageQuota || {}) },
    searchEngine: source.searchEngine || DEFAULT_APP_CONFIG.searchEngine,
    enrichmentConcurrency: Math.max(1, Number(source.enrichmentConcurrency) || DEFAULT_APP_CONFIG.enrichmentConcurrency),
    feishuSync: normalizeFeishuSync(source.feishuSync),
    license: normalizeLicense(source.license),
    updater: { ...DEFAULT_APP_CONFIG.updater, ...(source.updater || {}) },
    lanRemote: normalizeLanRemote(source.lanRemote),
  };
}
function redactSensitiveConfig(config) {
  const copy = strictCloneJson(config || {});
  if (copy.feishuSync) { delete copy.feishuSync.relayApiKey; delete copy.feishuSync.relayUrl; }
  if (copy.license) { delete copy.license.authCode; delete copy.license.deviceId; delete copy.license.verifiedUntil; delete copy.license.offlineLease; }
  return copy;
}
const MISSING_CONFIG = Symbol('missing app config');
async function readConfigFile() {
  const raw = await readJson(paths().appConfig, MISSING_CONFIG);
  if (raw === MISSING_CONFIG) return raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('App config must be a JSON object');
  }
  const schemaVersion = typeof raw.schemaVersion === 'string' && raw.schemaVersion.trim() !== ''
    ? Number(raw.schemaVersion)
    : raw.schemaVersion;
  if (typeof schemaVersion === 'number' && schemaVersion > SCHEMA_VERSION) {
    throw new Error('App config schema version is newer than this application supports');
  }
  return raw;
}
async function readLegacyLicenseMaterial() {
  const raw = await readConfigFile();
  const source = raw === MISSING_CONFIG ? null : raw;
  return {
    authCode: String(source?.license?.authCode || ''), relayUrl: String(source?.feishuSync?.relayUrl || ''),
    relayApiKey: String(source?.feishuSync?.relayApiKey || ''), deviceId: String(source?.license?.deviceId || ''),
    verifiedUntil: String(source?.license?.verifiedUntil || ''),
  };
}
const writeQueue = createSerialQueue();
// Reading app-config.json can also write when an older shape is normalized.
// Keep those writes and license cleanup ordered with partial settings edits.
function clearLegacyLicenseMaterial() {
  return writeQueue.run(async () => {
    const raw = await readConfigFile();
    if (raw === MISSING_CONFIG) return false;
    await writeJson(paths().appConfig, normalize(raw));
    return true;
  });
}
async function loadForWrite() {
  const raw = await readConfigFile();
  const source = raw === MISSING_CONFIG ? {} : raw;
  const next = normalize(source);
  if (raw === MISSING_CONFIG || JSON.stringify(source) !== JSON.stringify(next)) await writeJson(paths().appConfig, next);
  return next;
}
function load() {
  return writeQueue.run(loadForWrite);
}
async function save(patch) {
  return writeQueue.run(async () => {
    const current = await loadForWrite();
    const source = patch && typeof patch === 'object' ? patch : {};
    const next = normalize({
      ...current,
      ...source,
      storageQuota: { ...current.storageQuota, ...(source.storageQuota || {}) },
      feishuSync: { ...current.feishuSync, ...(source.feishuSync || {}) },
      license: { ...current.license, ...(source.license || {}) },
      updater: { ...current.updater, ...(source.updater || {}) },
      lanRemote: { ...current.lanRemote, ...(source.lanRemote || {}) },
    });
    await writeJson(paths().appConfig, next);
    return next;
  });
}
async function loadPublic() { return redactSensitiveConfig(await load()); }

module.exports = { clearLegacyLicenseMaterial, load, loadPublic, readLegacyLicenseMaterial, redactSensitiveConfig, save, DEFAULT_APP_CONFIG, DEFAULT_LAN_REMOTE_CONFIG, SCHEMA_VERSION };
