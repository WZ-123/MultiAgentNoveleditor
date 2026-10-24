'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createScfRedisRelayState } = require('../relay-worker/src/scf-redis-state.cjs');
const scf = require('../relay-worker/src/scf-entry.cjs');

class FakeD1 {
  constructor() {
    this.rates = new Map();
    this.idempotency = new Map();
  }

  prepare(sql) {
    const normalized = String(sql).replace(/\s+/gu, ' ').trim();
    return {
      bind: (...args) => ({
        first: async () => {
          if (normalized.includes('INSERT INTO relay_rate_limits')) {
            const next = (this.rates.get(args[0]) || 0) + 1;
            this.rates.set(args[0], next);
            return { count: next };
          }
          if (normalized.startsWith('SELECT status')) {
            const entry = this.idempotency.get(args[0]);
            return entry && entry.expiresAt > args[1]
              ? { status: entry.status, resultJson: entry.resultJson, requestFingerprint: entry.fingerprint || '' }
              : null;
          }
          throw new Error(`unsupported fake D1 first(): ${normalized}`);
        },
        run: async () => {
          if (normalized === 'DELETE FROM relay_rate_limits WHERE expires_at <= ?1') {
            return { meta: { changes: 0 } };
          }
          if (normalized === 'DELETE FROM relay_idempotency WHERE expires_at <= ?1') {
            for (const [key, entry] of this.idempotency) {
              if (entry.expiresAt <= args[0]) this.idempotency.delete(key);
            }
            return { meta: { changes: 0 } };
          }
          if (normalized.startsWith('DELETE FROM relay_idempotency') && normalized.includes('expires_at')) {
            const entry = this.idempotency.get(args[0]);
            if (entry && entry.expiresAt <= args[1]) this.idempotency.delete(args[0]);
            return { meta: { changes: 0 } };
          }
          if (normalized.startsWith('INSERT OR IGNORE INTO relay_idempotency')) {
            if (this.idempotency.has(args[0])) return { meta: { changes: 0 } };
            this.idempotency.set(args[0], { status: 'pending', token: args[1], fingerprint: args[2], resultJson: null, expiresAt: args[3] });
            return { meta: { changes: 1 } };
          }
          if (normalized.startsWith('UPDATE relay_idempotency')) {
            const entry = this.idempotency.get(args[0]);
            if (!entry || entry.status !== 'pending' || entry.token !== args[1]) return { meta: { changes: 0 } };
            this.idempotency.set(args[0], { ...entry, status: 'done', token: '', resultJson: args[2], expiresAt: args[3] });
            return { meta: { changes: 1 } };
          }
          if (normalized.startsWith('DELETE FROM relay_idempotency')) {
            const entry = this.idempotency.get(args[0]);
            const matches = entry?.status === 'pending' && entry.token === args[1];
            if (matches) this.idempotency.delete(args[0]);
            return { meta: { changes: matches ? 1 : 0 } };
          }
          throw new Error(`unsupported fake D1 run(): ${normalized}`);
        },
      }),
    };
  }
}

class FakeRedis {
  constructor() {
    this.status = 'ready';
    this.values = new Map();
  }

  async get(key) { return this.values.get(key) || null; }

  async set(key, value, ...args) {
    if (args.includes('NX') && this.values.has(key)) return null;
    this.values.set(key, value);
    return 'OK';
  }

  async eval(script, _keyCount, key, ...args) {
    if (script.includes('INCR')) {
      const next = Number(this.values.get(key) || 0) + 1;
      this.values.set(key, String(next));
      return next;
    }
    if (script.includes("'DEL'")) {
      const value = this.values.get(key);
      if (value == null || !value.startsWith(args[0])) return 0;
      this.values.delete(key);
      return 1;
    }
    if (script.includes("'SET'")) {
      const value = this.values.get(key);
      if (value == null || !value.startsWith(args[0])) return 0;
      const fingerprint = value.slice(args[0].length);
      this.values.set(key, `done:${fingerprint}\n${args[1]}`);
      return 1;
    }
    throw new Error('unsupported fake Redis script');
  }
}

async function assertStateContract(state, label) {
  assert.equal(await state.consume('rate', 1, 60, 1_000), true, `${label}: first request must pass`);
  assert.equal(await state.consume('rate', 1, 60, 1_000), false, `${label}: limit must be atomic`);
  assert.equal(await state.getIdempotency('job', 1_000), null);
  assert.equal(await state.claimIdempotency('job', 'claim-a', 'fp-a', 600, 1_000), true);
  assert.equal(await state.claimIdempotency('job', 'claim-b', 'fp-b', 600, 1_000), false);
  assert.deepEqual(await state.getIdempotency('job', 1_000), { pending: true, fingerprint: 'fp-a' });
  assert.equal(await state.completeIdempotency('job', 'wrong', { ok: true }, 600, 1_000), false);
  assert.equal(await state.completeIdempotency('job', 'claim-a', { receipt: 'saved' }, 600, 1_000), true);
  assert.deepEqual(await state.getIdempotency('job', 1_000), { done: true, fingerprint: 'fp-a', value: { receipt: 'saved' } });
  assert.equal(await state.claimIdempotency('released', 'claim-c', 'fp-c', 600, 1_000), true);
  await state.releaseIdempotency('released', 'claim-c');
  assert.equal(await state.getIdempotency('released', 1_000), null);
}

function normalizedPayload(body) {
  if (!body) return null;
  const parsed = JSON.parse(body);
  delete parsed.diagnosticId;
  return parsed;
}

async function assertAdapterParity(worker) {
  const cases = [
    { method: 'GET', path: '/api/v2/health' },
    { method: 'POST', path: '/api/v1/auth/verify', body: '{}' },
    { method: 'GET', path: '/missing' },
    { method: 'OPTIONS', path: '/api/v2/session/exchange' },
    {
      method: 'POST',
      path: '/api/v2/session/exchange',
      body: JSON.stringify({ authCode: 'test-code', installationId: 'A'.repeat(32), appVersion: '1.0.0', platform: 'test' }),
      expectedCode: 'relay_state_unavailable',
    },
  ];
  const inertHandlers = {
    exchangeLicense: async () => ({ valid: false, reason: 'invalid_code' }),
    uploadFeedback: async () => ({ fileToken: 'unused' }),
    submitFeedback: async () => ({ recordId: 'unused' }),
  };
  for (const item of cases) {
    const headers = item.body ? { 'content-type': 'application/json' } : undefined;
    const cloudflare = await worker.fetch(new Request(`https://relay.invalid${item.path}`, { method: item.method, headers, body: item.body }), {}, {});
    const scfResult = await scf.__test.handleScfEvent({
      httpMethod: item.method,
      path: item.path,
      headers: { Host: 'relay.invalid', ...(headers || {}) },
      body: item.body || '',
      requestContext: { sourceIp: '127.0.0.1' },
    }, { stateStore: null, handlers: inertHandlers });
    assert.equal(cloudflare.status, scfResult.statusCode, `${item.method} ${item.path}: platform status drift`);
    const cloudflareBody = cloudflare.status === 204 ? null : normalizedPayload(await cloudflare.text());
    const scfBody = scfResult.statusCode === 204 ? null : normalizedPayload(scfResult.body);
    assert.deepEqual(cloudflareBody, scfBody, `${item.method} ${item.path}: platform response drift`);
    if (item.expectedCode) assert.equal(cloudflareBody.code, item.expectedCode);
  }
}

async function assertAdapterOversize(worker) {
  const oversizedHeaders = { 'content-length': String(11 * 1024 * 1024), 'content-type': 'application/json' };
  const cloudflare = await worker.handleCloudflareRequest({
    url: 'https://relay.invalid/api/v2/feedback/upload',
    method: 'POST',
    headers: new Headers(oversizedHeaders),
    arrayBuffer: async () => { throw new Error('body must not be buffered for oversize requests'); },
  }, {});
  assert.equal(cloudflare.status, 413, 'Cloudflare adapter must reject oversize declared length before buffering');
  const cloudflareBody = normalizedPayload(await cloudflare.text());
  assert.equal(cloudflareBody.code, 'request_too_large');

  const scfResult = await scf.__test.handleScfEvent({
    httpMethod: 'POST',
    path: '/api/v2/feedback/upload',
    headers: { Host: 'relay.invalid', ...oversizedHeaders },
    body: 'x',
    requestContext: { sourceIp: '127.0.0.1' },
  }, { stateStore: null, handlers: {} });
  assert.equal(scfResult.statusCode, 413, 'SCF adapter must reject oversize declared length before buffering');
  const scfBody = normalizedPayload(scfResult.body);
  assert.equal(scfBody.code, 'request_too_large');
  assert.deepEqual(cloudflareBody, scfBody, 'oversize rejection must be identical across platforms');
}

async function assertScfSourceIp() {
  const { createMemoryRelayState } = require('../relay-worker/src/relay-core.cjs');
  const stateStore = createMemoryRelayState();
  const inertHandlers = {
    exchangeLicense: async () => ({ valid: false, reason: 'invalid_code' }),
    uploadFeedback: async () => ({}),
    submitFeedback: async () => ({}),
  };
  const options = {
    env: { RELAY_AUTH_CODE_PEPPER: 'test-only-pepper-that-is-long-enough' },
    stateStore,
    handlers: inertHandlers,
  };
  const exchangeBody = JSON.stringify({ authCode: 'code-x', installationId: 'A'.repeat(43), appVersion: '1.0.0', platform: 'test' });
  const event = (headers) => ({
    httpMethod: 'POST',
    path: '/api/v2/session/exchange',
    headers: { Host: 'relay.invalid', ...headers },
    body: exchangeBody,
    requestContext: { sourceIp: '6.6.6.6' },
  });
  // Five requests from the same last-hop IP stay under the per-IP limit.
  for (let i = 0; i < 5; i += 1) {
    const result = await scf.__test.handleScfEvent(event({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8' }), options);
    assert.equal(result.statusCode, 403);
  }
  // A different (spoofable) first hop with the same last hop is still limited.
  const limited = await scf.__test.handleScfEvent(event({ 'x-forwarded-for': '1.2.3.4, 8.8.8.8' }), options);
  assert.equal(limited.statusCode, 429, 'rate limit must key on the last XFF hop, not the spoofable first hop');
  // The same first hop with a different last hop is a different client.
  const fresh = await scf.__test.handleScfEvent(event({ 'x-forwarded-for': '9.9.9.9, 5.5.5.5' }), options);
  assert.equal(fresh.statusCode, 403, 'first XFF hop must not be trusted for rate limiting');
  // Without XFF the gateway-provided sourceIp is the fallback.
  for (let i = 0; i < 5; i += 1) {
    const result = await scf.__test.handleScfEvent(event({}), options);
    assert.equal(result.statusCode, 403);
  }
  const fallbackLimited = await scf.__test.handleScfEvent(event({}), options);
  assert.equal(fallbackLimited.statusCode, 429, 'sourceIp fallback must apply when XFF is absent');
}

async function run() {
  const cloudflareStateModule = await import(pathToFileURL(path.join(__dirname, '..', 'relay-worker', 'src', 'cloudflare-state.js')).href);
  await assertStateContract(cloudflareStateModule.createCloudflareRelayState(new FakeD1()), 'Cloudflare D1');
  await assertStateContract(createScfRedisRelayState('redis://test.invalid', { client: new FakeRedis() }), 'SCF Redis');
  const workerModule = await import(pathToFileURL(path.join(__dirname, '..', 'relay-worker', 'src', 'index.js')).href);
  await assertAdapterParity(workerModule.default);
  await assertAdapterOversize(workerModule);
  await assertScfSourceIp();

  const workerSource = fs.readFileSync(path.join(__dirname, '..', 'relay-worker', 'src', 'index.js'), 'utf8');
  const scfSource = fs.readFileSync(path.join(__dirname, '..', 'relay-worker', 'src', 'scf-entry.cjs'), 'utf8');
  for (const source of [workerSource, scfSource]) {
    assert.match(source, /createFeishuRelayHandlers/u);
    assert.doesNotMatch(source, /open\.feishu\.cn|tenant_access_token|listAllBitableRecords/u, 'platform adapter must not duplicate Feishu business logic');
  }
  console.log('TEST_PASS relay-platform-adapter-contract');
}

if (require.main === module) run().catch((error) => {
  console.error(`TEST_FAIL relay-platform-adapter-contract: ${error.stack || error}`);
  process.exitCode = 1;
});

module.exports = { FakeD1, FakeRedis, assertStateContract, run };
