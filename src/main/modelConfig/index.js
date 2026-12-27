'use strict';

const { cloneJson: clone } = require('../../domain/json.mjs');

const { createSerialQueue } = require('../store/serialQueue');

const crypto = require('node:crypto');
const { jsonDigest } = require('../jsonDigest');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { paths } = require('../store/paths');
const { readJson, writeJson } = require('../store/jsonStore');
const secrets = require('../store/secrets');
const { enrichModel } = require('./modelMetadata');
const { templateById, assertRuntimeCompatible, runtimeCompatibility } = require('./providerTemplates');

const SCHEMA_VERSION = 9;
const { normalizeRoleplaySettings, resolveRoleplayProfile } = require('../../domain/roleplayProfiles.mjs');
const VERIFICATION_VALUES = new Set(['unknown', 'ok', 'failed']);
const writeQueue = createSerialQueue();

function filePath() { return paths().modelConfig; }
function normalizeId(value, prefix) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || `${prefix}-${crypto.randomUUID()}`;
}
function nullablePositiveInt(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('模型容量参数必须是正整数或未知');
  return number;
}
function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).map((value) => String(value || '').trim()).filter(Boolean))];
}
function defaultState() {
  return { schemaVersion: SCHEMA_VERSION, revision: 0, credentials: [], connections: [], activeSelection: null, setupOperations: [] };
}
function normalizeUrl(value, label = 'API 地址') {
  const url = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${label}必须使用 HTTP 或 HTTPS`);
  url.hash = '';
  return url.toString().replace(/\/+$/u, '');
}
function normalizeQueryParams(value) {
  const result = {};
  for (const [key, item] of Object.entries(value && typeof value === 'object' ? value : {})) {
    const name = String(key || '').trim();
    if (name) result[name] = String(item ?? '');
  }
  return result;
}
function normalizeCredential(value) {
  const id = normalizeId(value?.id, 'credential');
  return { id, name: String(value?.name || id).trim() || id, secretRef: String(value?.secretRef || `credential:${id}:api-key`) };
}
function normalizeCapabilities(value = {}) {
  return {
    contextWindow: nullablePositiveInt(value.contextWindow),
    maxOutputTokens: nullablePositiveInt(value.maxOutputTokens),
    inputModalities: uniqueStrings(value.inputModalities),
    supportsTools: typeof value.supportsTools === 'boolean' ? value.supportsTools : null,
    supportsStructuredOutput: typeof value.supportsStructuredOutput === 'boolean' ? value.supportsStructuredOutput : null,
    reasoningEfforts: uniqueStrings(value.reasoningEfforts),
    verbosityLevels: uniqueStrings(value.verbosityLevels),
  };
}
function normalizeVerification(value = {}) {
  const byEffort = value.byEffort || (value.responses || value.tools ? { default: { responses: value.responses || 'unknown', tools: value.tools || 'unknown', verifiedAt: value.verifiedAt || null } } : {});
  return {
    byEffort: clone(byEffort),
    responses: VERIFICATION_VALUES.has(value.responses) ? value.responses : 'unknown',
    tools: VERIFICATION_VALUES.has(value.tools) ? value.tools : 'unknown',
    verifiedEfforts: uniqueStrings(value.verifiedEfforts),
    verifiedAt: value.verifiedAt ? String(value.verifiedAt) : null,
    credentialRevision: Number.isInteger(value.credentialRevision) && value.credentialRevision > 0 ? value.credentialRevision : null,
    errorCode: value.errorCode ? String(value.errorCode) : null,
  };
}
function normalizeModel(value, source = 'manual') {
  const id = String(value?.id || '').trim();
  if (!id) throw new Error('模型 ID 不能为空');
  return {
    id,
    name: String(value?.name || id).trim() || id,
    isDefault: value?.isDefault === true,
    capabilities: normalizeCapabilities(value?.capabilities || value),
    roleplay: normalizeRoleplaySettings(value?.roleplay),
    fieldSources: Object.fromEntries(Object.entries(value?.fieldSources || {}).map(([key, item]) => [String(key), String(item)])),
    availability: value?.availability === 'stale' ? 'stale' : 'available',
    verification: normalizeVerification(value?.verification),
    source: String(value?.source || source),
  };
}
function normalizeAuth(value = {}) {
  const mode = value.mode === 'header' ? 'header' : 'bearer';
  const headerName = mode === 'header' ? String(value.headerName || '').trim() : '';
  if (mode === 'header' && !/^[A-Za-z0-9-]{1,80}$/u.test(headerName)) throw new Error('自定义认证 Header 名称无效');
  return { mode, ...(headerName ? { headerName } : {}) };
}
function normalizeConnection(value) {
  const id = normalizeId(value?.id, 'connection');
  const models = (Array.isArray(value?.models) ? value.models : []).map((model) => normalizeModel(model));
  if (new Set(models.map((model) => model.id)).size !== models.length) throw new Error('同一连接内模型 ID 不能重复');
  const kind = value?.kind === 'codexSubscription' ? 'codexSubscription' : 'api';
  if (kind === 'codexSubscription') {
    return {
      id,
      kind,
      roleplay: normalizeRoleplaySettings(value?.roleplay),
      roleplayProvider: value?.roleplayProvider || '',
      name: String(value?.name || 'Codex 订阅').trim() || 'Codex 订阅',
      credentialId: '', baseUrl: '', queryParams: {}, auth: { mode: 'managed' },
      templateId: 'codex-subscription', modelsUrl: '',
      discovery: {
        status: models.length ? 'ok' : 'never',
        discoveredAt: value?.discovery?.discoveredAt ? String(value.discovery.discoveredAt) : null,
        errorCode: value?.discovery?.errorCode ? String(value.discovery.errorCode) : null,
      },
      models,
    };
  }
  return {
    id,
    kind,
    name: String(value?.name || id).trim() || id,
    credentialId: String(value?.credentialId || '').trim(),
    roleplay: normalizeRoleplaySettings(value?.roleplay),
    roleplayProvider: value?.roleplayProvider || '',
    baseUrl: normalizeUrl(value?.baseUrl, 'Responses Base URL'),
    queryParams: normalizeQueryParams(value?.queryParams),
    auth: normalizeAuth(value?.auth),
    templateId: String(value?.templateId || 'generic'),
    apiProtocol: templateById(value?.templateId || 'generic').protocol,
    modelsUrl: value?.modelsUrl ? normalizeUrl(value.modelsUrl, 'Models URL') : '',
    discovery: {
      status: ['never', 'ok', 'manual', 'failed'].includes(value?.discovery?.status) ? value.discovery.status : 'never',
      discoveredAt: value?.discovery?.discoveredAt ? String(value.discovery.discoveredAt) : null,
      errorCode: value?.discovery?.errorCode ? String(value.discovery.errorCode) : null,
    },
    models: models.map((model) => enrichModel(model, value?.baseUrl)),
  };
}
function validateState(input) {
  const state = { ...defaultState(), ...(input || {}), schemaVersion: SCHEMA_VERSION };
  state.revision = Number.isInteger(state.revision) && state.revision >= 0 ? state.revision : 0;
  state.credentials = (Array.isArray(state.credentials) ? state.credentials : []).map(normalizeCredential);
  state.connections = (Array.isArray(state.connections) ? state.connections : []).map(normalizeConnection);
  if (new Set(state.credentials.map((item) => item.id)).size !== state.credentials.length) throw new Error('凭据 ID 不能重复');
  if (new Set(state.credentials.map((item) => item.secretRef)).size !== state.credentials.length) throw new Error('同一 secretRef 只能对应一条凭据');
  if (new Set(state.connections.map((item) => item.id)).size !== state.connections.length) throw new Error('连接 ID 不能重复');
  const credentialIds = new Set(state.credentials.map((item) => item.id));
  for (const connection of state.connections) if (connection.kind === 'api' && !credentialIds.has(connection.credentialId)) throw new Error(`连接「${connection.name}」引用的 API 凭据不存在`);
  const active = state.activeSelection;
  if (!active || typeof active !== 'object') state.activeSelection = null;
  else {
    const connection = state.connections.find((item) => item.id === active.connectionId);
    const model = connection?.models.find((item) => item.id === active.modelId && item.availability === 'available');
    state.activeSelection = connection && model ? { connectionId: connection.id, modelId: model.id, reasoningEffort: active.reasoningEffort == null || active.reasoningEffort === '' ? null : String(active.reasoningEffort) } : null;
  }
  return state;
}
function legacyCapabilities(model = {}) {
  const caps = model.capabilities || model;
  return {
    contextWindow: caps.contextWindow ?? caps.context_window ?? null,
    maxOutputTokens: caps.maxOutputTokens ?? caps.max_output_tokens ?? null,
    inputModalities: caps.inputModalities || [],
    supportsTools: typeof caps.supportsTools === 'boolean' ? caps.supportsTools : null,
    supportsStructuredOutput: typeof caps.supportsStructuredOutput === 'boolean' ? caps.supportsStructuredOutput : null,
    reasoningEfforts: caps.reasoningEfforts || [],
    verbosityLevels: caps.verbosityLevels || [],
  };
}
const MISSING_CONFIG = Symbol('missing model config');
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function integerField(value) {
  return typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value) : value;
}
function checkRecords(items) {
  if (!Array.isArray(items) || !items.every(item => isRecord(item) && typeof item.id === 'string' && item.id.trim())) {
    throw new Error('模型配置中的记录列表或 ID 格式无效');
  }
}
async function readConfigFile() {
  const raw = await readJson(filePath(), MISSING_CONFIG);
  if (raw === MISSING_CONFIG) return { raw: null, version: null };
  if (!isRecord(raw)) throw new Error('模型配置必须是 JSON 对象');
  const version = integerField(raw.schemaVersion);
  if (typeof version === 'number' && version > SCHEMA_VERSION) throw new Error('模型配置版本高于当前应用支持的版本');
  if ([undefined, 3, 4].includes(version)) {
    if (!Array.isArray(raw.providers) || 'credentials' in raw || 'connections' in raw || 'setupOperations' in raw) {
      throw new Error('模型配置中的旧版服务商列表格式无效');
    }
  } else if (![6, 7, 8, SCHEMA_VERSION].includes(version)) {
    throw new Error('不支持的模型配置版本');
  } else {
    if ('providers' in raw) throw new Error('模型配置混用了旧版服务商和新版连接格式');
    for (const key of ['credentials', 'connections', 'setupOperations']) {
      if (key in raw) checkRecords(raw[key]);
    }
    for (const connection of raw.connections || []) {
      if ('models' in connection) checkRecords(connection.models);
    }
    if (raw.activeSelection != null && (!isRecord(raw.activeSelection) || !raw.activeSelection.connectionId || !raw.activeSelection.modelId)) {
      throw new Error('模型配置中的激活选择格式无效');
    }
    const revision = integerField(raw.revision);
    if ('revision' in raw && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error('模型配置修订号无效');
  }
  return { raw, version };
}

function migrateProviderState(raw) {
  const credentials = [];
  const bySecretRef = new Map();
  const connections = [];
  for (const provider of raw.providers) {
    if (!isRecord(provider) || ('models' in provider && !Array.isArray(provider.models))) {
      throw new Error('旧版服务商或模型列表格式无效');
    }
    const secretRef = String(provider?.secretRef || provider?.auth?.secretRef || `provider:${provider?.id || crypto.randomUUID()}:api-key`);
    let credential = bySecretRef.get(secretRef);
    if (!credential) {
      credential = normalizeCredential({ id: `credential-${provider?.id || crypto.randomUUID()}`, name: provider?.name || provider?.id || '迁移的 API Key', secretRef });
      bySecretRef.set(secretRef, credential);
      credentials.push(credential);
    }
    const legacyHeader = provider?.auth?.headerName || (provider?.adapterId === 'anthropic-messages' ? 'x-api-key' : '');
    const auth = legacyHeader && legacyHeader.toLowerCase() !== 'authorization' ? { mode: 'header', headerName: legacyHeader } : { mode: 'bearer' };
    const models = (provider.models || []).map(item => {
      const model = typeof item === 'string' ? { id: item, name: item } : item;
      if (!isRecord(model)) throw new Error('旧版模型记录格式无效');
      const capabilities = legacyCapabilities(model);
      return normalizeModel({ id: model.id, name: model.name, capabilities, fieldSources: Object.fromEntries(Object.keys(capabilities).map((key) => [key, 'legacy'])), verification: { responses: 'unknown', tools: 'unknown' }, source: 'legacy' }, 'legacy');
    });
    if (!provider?.baseUrl) continue;
    const hint = `${provider.id || ''} ${provider.name || ''}`.toLowerCase();
    connections.push(normalizeConnection({
      id: `connection-${provider.id || crypto.randomUUID()}`,
      name: provider.name || provider.id,
      credentialId: credential.id,
      baseUrl: provider.baseUrl,
      auth,
      templateId: hint.includes('kimi') ? 'kimi' : hint.includes('deepseek') ? 'deepseek' : provider.adapterId === 'anthropic-messages' ? 'anthropic' : 'generic',
      discovery: { status: 'never' },
      models,
    }));
  }
  return validateState({ credentials, connections, activeSelection: null, revision: 1 });
}
async function backupLegacyState(raw, version) {
  const dir = path.join(paths().root, 'migration-backups', 'responses-connections-v1');
  const file = path.join(dir, version === 7 ? 'model-config-pre-v8.json' : version === 6 ? 'model-config-pre-v7.json' : 'model-config-pre-v6.json');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try { await fsp.access(file); } catch { await writeJson(file, raw, { mode: 0o600 }); }
}
function legacyRecoveryPaths() {
  const dir = path.join(paths().root, 'migration-backups', 'responses-connections-v1');
  return {
    dir,
    providersBackup: path.join(dir, 'providers-pre-v6.json'),
    receipt: path.join(dir, 'providers-recovery-receipt.json'),
  };
}
async function legacyProvidersForRecovery(raw) {
  if (raw.credentials.length || raw.connections.length || raw.setupOperations.length) return null;
  const recovery = legacyRecoveryPaths();
  if (await readJson(recovery.receipt, null)) return null;
  const legacyFile = path.join(paths().root, 'providers.json');
  const legacy = await readJson(legacyFile, null);
  return Array.isArray(legacy?.providers) && legacy.providers.length ? legacy : null;
}
async function recoverLegacyProviders(legacy, recovered) {
  const recovery = legacyRecoveryPaths();
  await fsp.mkdir(recovery.dir, { recursive: true, mode: 0o700 });
  try { await fsp.access(recovery.providersBackup); }
  catch { await writeJson(recovery.providersBackup, legacy, { mode: 0o600 }); }
  const secretMigration = await secrets.migratePlainRecords();
  await writeJson(filePath(), recovered, { mode: 0o600 });
  await writeJson(recovery.receipt, {
    schemaVersion: 1,
    recoveredAt: new Date().toISOString(),
    source: 'providers.json',
    providerCount: legacy.providers.length,
    credentialCount: recovered.credentials.length,
    connectionCount: recovered.connections.length,
    migratedSecretCount: secretMigration.migrated || 0,
    unrecoverableSecretCount: secretMigration.unrecoverable || 0,
  }, { mode: 0o600 });
  return recovered;
}
function prepareState(raw, version) {
  if (!raw) return { ...defaultState(), revision: 1 };
  if (version === undefined || version < 6) return migrateProviderState(raw);
  const state = { ...raw, revision: integerField(raw.revision) };
  if (version === 6 || version === 7) {
    const active = raw.activeSelection;
    state.connections = (raw.connections || []).map(connection => ({
      ...connection,
      models: (connection.models || []).map(model => {
        const verification = model.verification || {};
        const effort = active?.connectionId === connection.id && active?.modelId === model.id
          ? active.reasoningEffort || 'default' : 'default';
        const result = { responses: verification.responses || 'unknown', tools: verification.tools || 'unknown', verifiedAt: verification.verifiedAt || null };
        return { ...model, verification: { ...verification, byEffort: { [effort]: result } } };
      }),
    }));
  }
  return validateState(state);
}
async function loadForWrite() {
  const { raw, version } = await readConfigFile();
  // Finish validation before creating backups, migrating secrets or replacing the file.
  const state = prepareState(raw, version);
  const legacy = await legacyProvidersForRecovery(state);
  const recovered = legacy && migrateProviderState(legacy);
  if (raw && version !== SCHEMA_VERSION) await backupLegacyState(raw, version);
  if (recovered) return recoverLegacyProviders(legacy, { ...recovered, revision: state.revision + 1 });
  if (version !== SCHEMA_VERSION) {
    await secrets.migratePlainRecords().catch(() => ({ migrated: 0 }));
    await writeJson(filePath(), state, { mode: 0o600 });
  }
  return state;
}
async function load() {
  const { raw, version } = await readConfigFile();
  if (version === SCHEMA_VERSION) {
    const state = prepareState(raw, version);
    if (!await legacyProvidersForRecovery(state)) return state;
  }
  // Migration and legacy recovery can write. Re-read inside the same queue as
  // edits so that a late reader cannot publish a superseded snapshot.
  return writeQueue.run(loadForWrite);
}
// Connection editors historically bind an omitted revision to their opening
// snapshot. An explicit null permits an edit against the latest configuration.
async function editConnections(edit, expectedRevision) {
  let revision = expectedRevision;
  if (revision === undefined) revision = (await load()).revision;
  else if (revision !== null) revision = Number(revision);
  return mutateState(edit, revision, '模型配置已被其他窗口修改，请刷新后重试');
}
function invalidateConnection(connection) {
  connection.models = connection.models.map((model) => ({ ...model, verification: normalizeVerification() }));
}
async function publicSnapshot() {
  const state = await load();
  const credentials = await Promise.all(state.credentials.map(async (credential) => {
    const status = await secrets.getSecretStatus(credential.secretRef);
    return { ...credential, secretStatus: { present: status.present, readable: status.readable, issue: status.issue || null, revision: status.revision || 0 }, connectionCount: state.connections.filter((item) => item.credentialId === credential.id).length };
  }));
  return { ...state, credentials, connections: state.connections.map(connection => ({ ...connection,
    endpointCompatibility: connection.kind === 'api' ? runtimeCompatibility(connection) : { runtimeCompatible: true },
  })) };
}
async function saveCredential(input, expectedRevision) {
  let stagedRef;
  let previousRef;
  let committed = false;
  try {
    const saved = await mutateState(async (state) => {
      const current = state.credentials.find((item) => item.id === input?.id);
      const credential = normalizeCredential({ ...current, ...input, secretRef: current?.secretRef || input?.secretRef });
      const apiKey = String(input?.apiKey || '').trim();
      if (!current && !apiKey) throw new Error('新凭据必须填写 API Key');
      if (apiKey) {
        // Stage an immutable record. Only the config commit makes it current;
        // failed writes never replace a key used by the existing configuration.
        const previous = current ? await secrets.getSecretStatus(current.secretRef) : null;
        previousRef = current?.secretRef;
        stagedRef = `credential:${credential.id}:${crypto.randomUUID()}:api-key`;
        await secrets.setSecret(stagedRef, apiKey, { previousRevision: previous?.revision || 0 });
        credential.secretRef = stagedRef;
        for (const connection of state.connections.filter((item) => item.credentialId === credential.id)) invalidateConnection(connection);
      }
      const index = state.credentials.findIndex((item) => item.id === credential.id);
      if (index >= 0) state.credentials[index] = credential; else state.credentials.push(credential);
    }, expectedRevision);
    committed = true;
    return saved;
  } catch (error) {
    if (stagedRef) {
      const current = await load().catch(() => null);
      if (!current || current.credentials.some((item) => item.secretRef === stagedRef)) {
        throw Object.assign(new Error('凭据保存结果尚需确认，请刷新配置后检查；使用前仍需重新验证。'), { code: 'credential_save_uncertain', cause: error });
      }
    }
    throw error;
  } finally {
    // A storage error can occur after config rename (fsync/read-back). Keep the
    // staged record on failure: it may already be referenced by that commit.
    // Unreferenced staged records are inert; never roll back a possibly live key.
    if (committed && previousRef) await secrets.deleteSecret(previousRef).catch(() => {});
  }
}
async function deleteCredential(id, expectedRevision) {
  let removedRef;
  const saved = await mutateState((state) => {
    const credential = state.credentials.find((item) => item.id === String(id));
    if (!credential) return;
    const references = [...state.connections.filter((item) => item.credentialId === credential.id), ...(state.setupOperations || []).filter((item) => item.credentialId === credential.id && item.status !== 'complete')].map((item) => ({ id: item.id, name: item.name || '未完成配置' }));
    if (references.length) { const error = new Error(`API 凭据仍被 ${references.length} 个 Responses 连接引用`); error.code = 'credential_in_use'; error.references = references; throw error; }
    state.credentials = state.credentials.filter((item) => item.id !== credential.id);
    removedRef = credential.secretRef;
  }, expectedRevision);
  if (removedRef) await secrets.deleteSecret(removedRef).catch(() => {});
  return saved;
}
function connectionRouteIdentity(connection) {
  return JSON.stringify({ kind: connection.kind, credentialId: connection.credentialId, baseUrl: connection.baseUrl, queryParams: connection.queryParams, auth: connection.auth, templateId: connection.templateId, apiProtocol: connection.apiProtocol });
}
async function saveConnection(input, expectedRevision) {
  return editConnections((state) => {
    const current = state.connections.find((item) => item.id === input?.id);
    const connection = normalizeConnection({ ...current, ...input });
    if (connection.kind === 'api' && !state.credentials.some((item) => item.id === connection.credentialId)) throw new Error('请选择有效的 API 凭据');
    if (current && connectionRouteIdentity(current) !== connectionRouteIdentity(connection)) invalidateConnection(connection);
    const index = state.connections.findIndex((item) => item.id === connection.id);
    if (index >= 0) state.connections[index] = connection; else state.connections.push(connection);
    if (state.activeSelection?.connectionId === connection.id) {
      const model = connection.models.find((item) => item.id === state.activeSelection.modelId);
      if (!model || model.availability === 'stale' || model.verification.responses !== 'ok') state.activeSelection = null;
    }
  }, expectedRevision);
}
async function deleteConnection(id, expectedRevision) {
  return editConnections((state) => {
    state.connections = state.connections.filter((item) => item.id !== String(id));
    if (state.activeSelection?.connectionId === id) state.activeSelection = null;
  }, expectedRevision);
}
async function updateModelVerification({ connectionId, modelId, mode, reasoningEffort, ok, errorCode, credentialRevision, expectedConnection }, expectedRevision) {
  return mutateState(async (state) => {
    const connection = state.connections.find((item) => item.id === connectionId);
    const model = connection?.models.find((item) => item.id === modelId);
    if (!connection || !model) throw new Error('待验证模型不存在');
    if (connection.kind === 'api') {
      assertRuntimeCompatible(connection);
      const credential = state.credentials.find((item) => item.id === connection.credentialId);
      const currentSecret = credential ? await secrets.getSecretStatus(credential.secretRef) : null;
      if (currentSecret?.revision !== credentialRevision || !currentSecret?.readable
        || (expectedConnection && connectionRouteIdentity(connection) !== connectionRouteIdentity(expectedConnection))) {
        const error = new Error('验证期间连接或 Key 已变更，请重新验证');
        error.code = 'verification_obsolete';
        throw error;
      }
    }
    const verification = normalizeVerification(connection.kind === 'api' && model.verification.credentialRevision !== credentialRevision ? {} : model.verification);
    if (mode === 'responses') verification.responses = ok ? 'ok' : 'failed';
    else if (mode === 'tools') verification.tools = ok ? 'ok' : 'failed';
    else throw new Error('未知模型验证模式');
    if (ok && reasoningEffort && !verification.verifiedEfforts.includes(reasoningEffort)) verification.verifiedEfforts.push(reasoningEffort);
    verification.verifiedAt = new Date().toISOString();
    verification.credentialRevision = credentialRevision || null;
    verification.errorCode = ok ? null : String(errorCode || 'verification_failed');
    verification.byEffort[reasoningEffort || 'default'] = { ...(verification.byEffort[reasoningEffort || 'default'] || { responses: 'unknown', tools: 'unknown' }), [mode]: ok ? 'ok' : 'failed', verifiedAt: verification.verifiedAt, credentialRevision: verification.credentialRevision, errorCode: verification.errorCode };
    model.verification = verification;
    if (!ok && mode === 'responses' && state.activeSelection?.connectionId === connectionId && state.activeSelection?.modelId === modelId && (state.activeSelection.reasoningEffort || null) === (reasoningEffort || null)) state.activeSelection = null;
  }, expectedRevision);
}
async function saveRoleplaySettings({ connectionId, modelId, settings, provider }, expectedRevision) {
  return mutateState(state => {
    const connection = state.connections.find(c => c.id === connectionId);
    if (!connection) throw new Error('模型服务已不存在');
    const target = modelId ? connection.models.find(m => m.id === modelId) : connection;
    if (!target) throw new Error('模型已不存在');
    target.roleplay = normalizeRoleplaySettings(settings);
    if (provider !== undefined) {
      if (!['', 'generic', 'openai', 'anthropic', 'kimi', 'xai', 'deepseek', 'qwen', 'glm', 'minimax', 'google'].includes(provider)) throw new Error('未知服务商身份');
      connection.roleplayProvider = provider;
    }
  }, expectedRevision);
}
async function setActive({ connectionId, modelId, reasoningEffort }, expectedRevision) {
  return mutateState(async (state) => {
    const connection = state.connections.find((item) => item.id === connectionId);
    const model = connection?.models.find((item) => item.id === modelId);
    if (!connection || !model || model.availability !== 'available') throw new Error('Responses 模型不存在或已不可用');
    if (connection.kind !== 'codexSubscription' && verificationFor(model, reasoningEffort).responses !== 'ok') throw new Error('此思考档位必须先通过文本验证');
    if (connection.kind === 'api') {
      assertRuntimeCompatible(connection);
      const credential = state.credentials.find((item) => item.id === connection.credentialId);
      const secret = credential && await secrets.getSecretStatus(credential.secretRef);
      if (!secret?.readable || verificationFor(model, reasoningEffort).credentialRevision !== secret.revision) throw new Error('API 凭据已改变，请重新验证此思考档位');
    }
    const effort = reasoningEffort == null || reasoningEffort === '' ? null : String(reasoningEffort);
    if (effort && !model.capabilities.reasoningEfforts.includes(effort) && !model.verification.verifiedEfforts.includes(effort)) throw new Error('该 reasoning effort 尚未由供应商声明或实际验证');
    state.activeSelection = { connectionId, modelId, reasoningEffort: effort };
    state.selectionNotice = '';
  }, expectedRevision);
}
async function connectionRoute(connectionId, modelId) {
  const state = await load();
  const selection = connectionId ? { connectionId, modelId } : state.activeSelection;
  const connection = state.connections.find((item) => item.id === selection?.connectionId);
  const model = connection?.models.find((item) => item.id === (modelId || selection?.modelId));
  if (!connection || !model || model.availability !== 'available') { const error = new Error('尚未配置可用的 Responses 连接'); error.code = 'responses_provider_required'; throw error; }
  if (connection.kind === 'codexSubscription') {
    const effort = connectionId ? null : state.activeSelection?.reasoningEffort ?? null;
    const fingerprint = jsonDigest({ kind: connection.kind, connection: connection.id, model: model.id, effort, revision: state.revision });
    return { connection: clone(connection), model: clone(model), reasoningEffort: effort, apiKey: '', credentialRevision: null, fingerprint, modelProvider: 'openai' };
  }
  assertRuntimeCompatible(connection);
  const credential = state.credentials.find((item) => item.id === connection.credentialId);
  const secret = credential ? await secrets.getSecretStatus(credential.secretRef) : null;
  if (!secret?.readable || !secret.value) { const error = new Error(`Responses 连接「${connection.name}」缺少可读取的 API Key`); error.code = 'responses_provider_required'; throw error; }
  const effort = connectionId ? null : state.activeSelection?.reasoningEffort ?? null;
  const fingerprint = jsonDigest({ connection, model: model.id, effort, secretRevision: secret.revision });
  return { connection: clone(connection), model: clone(model), reasoningEffort: effort, apiKey: secret.value, credentialRevision: secret.revision, fingerprint, modelProvider: 'mana_responses' };
}

async function saveCodexSubscription(models, expectedRevision) {
  return editConnections((state) => {
    const index = state.connections.findIndex((item) => item.kind === 'codexSubscription');
    const previous = state.connections[index];
    const previousModels = new Map(previous?.models.map(model => [model.id, model]) || []);
    const normalizedModels = (Array.isArray(models) ? models : []).map((model) => {
      const normalized = normalizeModel({
        ...model,
        verification: { responses: 'ok', tools: 'ok', verifiedEfforts: model.capabilities?.reasoningEfforts || [], verifiedAt: new Date().toISOString() },
        source: 'codex',
      }, 'codex');
      normalized.roleplay = previousModels.get(normalized.id)?.roleplay || normalized.roleplay;
      return normalized;
    });
    if (!normalizedModels.length) throw new Error('Codex 订阅未返回可用模型');
    const connection = normalizeConnection({
      ...previous, id: 'codex-subscription', kind: 'codexSubscription', name: 'Codex 订阅', models: normalizedModels,
      discovery: { status: 'ok', discoveredAt: new Date().toISOString() },
    });
    if (index >= 0) state.connections[index] = connection; else state.connections.unshift(connection);
    // Refresh never selects a model. validateState clears a removed selection.
    if (state.activeSelection?.connectionId === connection.id && !normalizedModels.some((model) => model.id === state.activeSelection.modelId)) state.selectionNotice = '当前订阅模型已从列表消失，请重新选择模型。';
  }, expectedRevision);
}
async function credentialSecret(credentialId) {
  const state = await load();
  const credential = state.credentials.find((item) => item.id === String(credentialId || ''));
  if (!credential) { const error = new Error('API 凭据不存在'); error.code = 'credential_unavailable'; throw error; }
  const status = await secrets.getSecretStatus(credential.secretRef);
  if (!status.readable || !status.value) { const error = new Error(`API 凭据「${credential.name}」不可读取`); error.code = 'credential_unavailable'; throw error; }
  return { value: status.value, revision: status.revision, credential: clone(credential) };
}
async function activeRoute(connectionId = '', modelId = '') {
  const route = await connectionRoute(connectionId, modelId);
  if (route.connection.kind === 'api') route.model.verification = { ...route.model.verification, ...verificationFor(route.model, route.reasoningEffort) };
  if (route.model.verification.responses !== 'ok' || (route.connection.kind === 'api' && route.model.verification.credentialRevision !== route.credentialRevision)) {
    const error = new Error('当前模型尚未通过 Responses 文本验证');
    error.code = 'responses_provider_required';
    throw error;
  }
  return route;
}
function stateTokenSync() { return `model-config-v${SCHEMA_VERSION}`; }
function mergeDiscoveredModels(existingModels, discoveredModels) {
  const existing = new Map((existingModels || []).map((model) => [model.id, normalizeModel(model)]));
  const merged = (discoveredModels || []).map((model) => {
    const prior = existing.get(model.id); existing.delete(model.id);
    if (!prior) return normalizeModel(model, 'provider');
    const next = normalizeModel(model, 'provider');
    for (const [field, source] of Object.entries(prior.fieldSources || {})) if (source === 'manual') { next.capabilities[field] = prior.capabilities[field]; next.fieldSources[field] = 'manual'; }
    next.verification = prior.verification;
    next.roleplay = prior.roleplay;
    return next;
  });
  for (const prior of existing.values()) merged.push({ ...prior, availability: 'stale' });
  return merged;
}


function verificationFor(model, effort) {
  return model?.verification?.byEffort?.[effort || 'default'] || { responses: 'unknown', tools: 'unknown' };
}
// All operation mutations share the configuration write queue; no stale whole-file writes.
async function mutateState(fn, expectedRevision, staleMessage = '配置已更新，输入已保留，请重新提交') {
  return writeQueue.run(async () => {
    const state = await loadForWrite();
    if (expectedRevision != null && state.revision !== expectedRevision) throw Object.assign(new Error(staleMessage), { code: 'model_config_stale' });
    await fn(state);
    const next = validateState({ ...state, revision: state.revision + 1 });
    await writeJson(filePath(), next, { mode: 0o600 });
    return clone(next);
  });
}
async function candidateRoute(connection, modelId) {
  const model = connection.models.find((item) => item.id === modelId);
  if (!model) throw new Error('请选择有效模型');
  const secret = await credentialSecret(connection.credentialId);
  return { connection: clone(connection), model: clone(model), apiKey: secret.value, credentialRevision: secret.revision, reasoningEffort: null, fingerprint: crypto.createHash('sha256').update(connectionRouteIdentity(connection) + secret.revision + modelId).digest('hex'), modelProvider: 'mana_responses' };
}

module.exports = { saveRoleplaySettings, resolveRoleplayProfile, verificationFor, mutateState, candidateRoute, connectionRouteIdentity, SCHEMA_VERSION, activeRoute, connectionRoute, credentialSecret, deleteConnection, deleteCredential, load, mergeDiscoveredModels, normalizeCapabilities, normalizeConnection, normalizeCredential, normalizeModel, publicSnapshot, saveCodexSubscription, saveConnection, saveCredential, setActive, stateTokenSync, updateModelVerification, validateState };
