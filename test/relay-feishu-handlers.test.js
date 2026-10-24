'use strict';

const assert = require('node:assert/strict');
const {
  createFeishuRelayHandlers,
  textField,
} = require('../relay-worker/src/feishu-handlers.cjs');

const HOST = 'https://open.feishu.cn';

function feishuEnv() {
  return {
    FEISHU_APP_ID: 'cli_test',
    FEISHU_APP_SECRET: 'secret',
    FEISHU_APP_TOKEN: 'appToken',
    FEISHU_TABLE_ID: 'tblFeedback',
    FEISHU_AUTH_TABLE_ID: 'tblAuth',
  };
}

function fakeResponse(statusCode, data) {
  return { status: statusCode, json: async () => data };
}

function tokenResponse(token = 'tenant-token') {
  return fakeResponse(200, { code: 0, tenant_access_token: token, expire: 7200 });
}

async function testTextField() {
  assert.equal(textField([{ text: 'ab' }, { text: 'cd' }]), 'abcd');
  assert.equal(textField([{ text: 'ab' }, 'tail']), 'abtail');
  assert.equal(textField('plain'), 'plain');
  assert.equal(textField(42), '42');
  assert.equal(textField(null), '');
  assert.equal(textField(undefined), '');
}

async function testTokenCache() {
  let tokenCalls = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/tenant_access_token/internal')) {
      tokenCalls += 1;
      return tokenResponse();
    }
    if (url.includes('/records/search')) return fakeResponse(200, { code: 0, data: { items: [] } });
    if (url.endsWith('/records') && options.method === 'POST') {
      return fakeResponse(200, { code: 0, data: { record: { record_id: 'rec-1', created_time: 1 } } });
    }
    throw new Error(`unexpected fetch: ${options.method} ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  await handlers.submitFeedback({ data: { feedbackId: 'fb-a', fields: {}, fileTokens: [] } });
  await handlers.submitFeedback({ data: { feedbackId: 'fb-b', fields: {}, fileTokens: [] } });
  assert.equal(tokenCalls, 1, 'tenant_access_token must be cached per app_id');
}

async function testSearchDedup() {
  let listed = false;
  let putBody = null;
  const fetchImpl = async (url, options) => {
    if (url.includes('/tenant_access_token/internal')) return tokenResponse();
    if (url.includes('/records/search')) {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      assert.equal(body.filter.conjunction, 'and');
      assert.deepEqual(body.filter.conditions, [
        { field_name: 'feedbackId', operator: 'is', value: ['fb-dup'] },
      ]);
      return fakeResponse(200, {
        code: 0,
        data: { items: [{ record_id: 'rec-existing', fields: { feedbackId: [{ text: 'fb-' }, { text: 'dup' }] } }] },
      });
    }
    if (url.includes('/records?')) {
      listed = true;
      return fakeResponse(200, { code: 0, data: { items: [] } });
    }
    if (options.method === 'PUT') {
      putBody = JSON.parse(options.body);
      return fakeResponse(200, { code: 0, data: {} });
    }
    throw new Error(`unexpected fetch: ${options.method} ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  const result = await handlers.submitFeedback({ data: { feedbackId: 'fb-dup', fields: { title: 'x' }, fileTokens: [] } });
  assert.equal(result.status, 'deduplicated');
  assert.equal(result.recordId, 'rec-existing');
  assert.equal(listed, false, 'dedup must use the search API, not a full table scan');
  assert.equal(putBody.fields.feedbackId, 'fb-dup');
}

async function testSearchFailurePropagates() {
  const fetchImpl = async (url) => {
    if (url.includes('/tenant_access_token/internal')) return tokenResponse();
    if (url.includes('/records/search')) return fakeResponse(400, { code: 1254045, msg: 'table not found' });
    throw new Error(`unexpected fetch: ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  await assert.rejects(
    () => handlers.submitFeedback({ data: { feedbackId: 'fb-x', fields: {}, fileTokens: [] } }),
    (error) => error.feishuError?.type === 'terminal' && error.feishuError?.code === 'table_not_found',
  );
}

async function testForcedFeedbackIdAndOrphanCleanup() {
  const deleted = [];
  let createBody = null;
  const fetchImpl = async (url, options) => {
    if (url.includes('/tenant_access_token/internal')) return tokenResponse();
    if (url.includes('/records/search')) return fakeResponse(200, { code: 0, data: { items: [] } });
    if (options.method === 'DELETE') {
      deleted.push(url);
      return fakeResponse(200, { code: url.includes('type=bitable_file') ? 0 : 999 });
    }
    if (url.endsWith('/records') && options.method === 'POST') {
      createBody = JSON.parse(options.body);
      return fakeResponse(200, { code: 1254045, msg: 'table not found' });
    }
    throw new Error(`unexpected fetch: ${options.method} ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  await assert.rejects(
    () => handlers.submitFeedback({
      data: { feedbackId: 'fb-real', fields: { feedbackId: 'fb-forged', title: 'x' }, fileTokens: ['tok-1'] },
    }),
    (error) => error.feishuError?.code === 'table_not_found',
  );
  assert.equal(createBody.fields.feedbackId, 'fb-real', 'relay must force the server-side feedbackId');
  assert.deepEqual(deleted, [
    `${HOST}/open-apis/drive/v1/files/tok-1?type=bitable_image`,
    `${HOST}/open-apis/drive/v1/files/tok-1?type=bitable_file`,
  ], 'orphaned uploads must be deleted best-effort on submit failure');
}

async function testDeviceRegistrationMerge() {
  const installationIdHash = 'b'.repeat(64);
  const authRecord = {
    record_id: 'rec-auth',
    fields: {
      '授权码': [{ text: 'code-' }, { text: '123' }],
      '状态': 'active',
      '最大设备数': 5,
      '设备标识符': JSON.stringify(['device-a']),
    },
  };
  let putAttempts = 0;
  let lastWritten = null;
  const fetchImpl = async (url, options) => {
    if (url.includes('/tenant_access_token/internal')) return tokenResponse();
    if (url.includes('/tables/tblAuth/records?')) {
      return fakeResponse(200, { code: 0, data: { items: [authRecord], has_more: false } });
    }
    if (url.endsWith(`/tables/tblAuth/records/${authRecord.record_id}`) && options.method === 'GET') {
      return fakeResponse(200, { code: 0, data: { record: authRecord } });
    }
    if (url.endsWith(`/tables/tblAuth/records/${authRecord.record_id}`) && options.method === 'PUT') {
      putAttempts += 1;
      lastWritten = JSON.parse(options.body);
      if (putAttempts === 1) {
        // A concurrent registrar wins the race; the record now holds a foreign device.
        authRecord.fields['设备标识符'] = JSON.stringify(['device-a', 'device-foreign']);
        return fakeResponse(200, { code: 1254001, msg: 'write conflict' });
      }
      return fakeResponse(200, { code: 0, data: {} });
    }
    throw new Error(`unexpected fetch: ${options.method} ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  const result = await handlers.exchangeLicense({
    authCode: 'code-123', installationIdHash, appVersion: '1.0.0', platform: 'test',
  });
  assert.equal(result.valid, true);
  assert.equal(putAttempts, 2, 'a failed write must be retried against a fresh read');
  const written = JSON.parse(lastWritten.fields['设备标识符']);
  assert.deepEqual(
    [...written].sort(),
    ['device-a', 'device-foreign', installationIdHash].sort(),
    'the merge must keep concurrently registered devices',
  );
  assert.equal(result.deviceCount, 3);
}

async function testDeviceLimitRecheckedBeforeWrite() {
  const installationIdHash = 'c'.repeat(64);
  const authRecord = {
    record_id: 'rec-auth',
    fields: {
      '授权码': 'code-9',
      '最大设备数': 2,
      '设备标识符': JSON.stringify(['device-a']),
    },
  };
  let putAttempts = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('/tenant_access_token/internal')) return tokenResponse();
    if (url.includes('/tables/tblAuth/records?')) {
      return fakeResponse(200, { code: 0, data: { items: [authRecord], has_more: false } });
    }
    if (options.method === 'GET') return fakeResponse(200, { code: 0, data: { record: authRecord } });
    if (options.method === 'PUT') {
      putAttempts += 1;
      authRecord.fields['设备标识符'] = JSON.stringify(['device-a', 'device-foreign']);
      return fakeResponse(200, { code: 1254001, msg: 'write conflict' });
    }
    throw new Error(`unexpected fetch: ${options.method} ${url}`);
  };
  const handlers = createFeishuRelayHandlers(feishuEnv(), { fetchImpl });
  const result = await handlers.exchangeLicense({
    authCode: 'code-9', installationIdHash, appVersion: '1.0.0', platform: 'test',
  });
  assert.equal(result.valid, false);
  assert.equal(result.reason, 'device_limit_reached');
  assert.equal(result.deviceCount, 2);
  assert.equal(result.maxDevices, 2);
  assert.equal(putAttempts, 1, 'the re-check on a fresh read must stop further writes');
}

async function run() {
  const tests = [
    testTextField,
    testTokenCache,
    testSearchDedup,
    testSearchFailurePropagates,
    testForcedFeedbackIdAndOrphanCleanup,
    testDeviceRegistrationMerge,
    testDeviceLimitRecheckedBeforeWrite,
  ];
  for (const test of tests) { await test(); console.log(`PASS ${test.name}`); }
  console.log(`TEST_PASS relay-feishu-handlers ${tests.length}/${tests.length}`);
}

if (require.main === module) run().catch((error) => {
  console.error(`TEST_FAIL relay-feishu-handlers: ${error.stack || error}`);
  process.exitCode = 1;
});

module.exports = { run };
