const assert = require('node:assert/strict');
const fs = require('node:fs').promises;
const path = require('node:path');
const os = require('node:os');

const tempRoot = path.join(os.tmpdir(), `mana-sync-${Date.now()}`);
process.env.MANA_USER_DATA_ROOT = tempRoot;

const feedbackOutbox = require('../src/main/store/feedbackOutbox');
const { computeNextRetryAt, classifyError } = require('../src/main/sync/feedbackSyncWorker');
const fieldMapper = require('../src/main/feishu/fieldMapper');
const syncLock = require('../src/main/sync/syncLock');

let _testChain = Promise.resolve();

function test(name, fn) {
  _testChain = _testChain
    .then(fn)
    .then(() => {
      console.log(`PASS ${name}`);
    })
    .catch((err) => {
      console.error(`FAIL ${name}: ${err.message || err}`);
      process.exitCode = 1;
    });
}

test('FS1_submitFeedback_has_sync_metadata', async () => {
  const result = await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-1',
    createdAt: '2026-05-16T00:00:00.000Z',
    userInput: { issueTitle: 'Sync test', feedbackMode: 'context-with-logs' },
    environment: {},
  });

  assert.equal(result.syncStatus, 'pending');

  const record = await feedbackOutbox.getRecord('fb-test-sync-1');
  assert.equal(record.syncStatus, 'pending');
  assert.equal(record.retryCount, 0);
  assert.equal(record.lastSendAttemptAt, null);
  assert.equal(record.remoteRecordId, null);
  assert.equal(record.remoteTableId, null);
  assert.deepEqual(record.remoteAttachmentTokens, []);
  assert.equal(record.endpointProfile, 'dev');
});

test('FS2_updateSyncMeta_updates_status_and_index', async () => {
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-2',
    userInput: { issueTitle: 'Update test' },
  });

  const updated = await feedbackOutbox.updateSyncMeta('fb-test-sync-2', {
    syncStatus: 'syncing',
    retryCount: 1,
    lastError: 'Network timeout',
  });

  assert.equal(updated.syncStatus, 'syncing');
  assert.equal(updated.retryCount, 1);
  assert.equal(updated.lastError, 'Network timeout');

  const index = await feedbackOutbox.readIndex();
  const item = index.items.find((i) => i.feedbackId === 'fb-test-sync-2');
  assert.ok(item);
  assert.equal(item.syncStatus, 'syncing');
});

test('FS3_listPendingForSync_filters_correctly', async () => {
  // pending record
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-3a',
    userInput: { issueTitle: 'Pending A' },
  });

  // retryable_failed with nextRetryAt in the past
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-3b',
    userInput: { issueTitle: 'Retryable B' },
  });
  await feedbackOutbox.updateSyncMeta('fb-test-sync-3b', {
    syncStatus: 'retryable_failed',
    nextRetryAt: '2020-01-01T00:00:00.000Z',
  });

  // retryable_failed with nextRetryAt in the future
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-3c',
    userInput: { issueTitle: 'Future C' },
  });
  await feedbackOutbox.updateSyncMeta('fb-test-sync-3c', {
    syncStatus: 'retryable_failed',
    nextRetryAt: '2099-01-01T00:00:00.000Z',
  });

  // sent record
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-3d',
    userInput: { issueTitle: 'Sent D' },
  });
  await feedbackOutbox.updateSyncMeta('fb-test-sync-3d', { syncStatus: 'sent' });

  const pending = await feedbackOutbox.listPendingForSync();
  const ids = pending.map((r) => r.feedbackId);

  assert.ok(ids.includes('fb-test-sync-3a'), 'Should include pending');
  assert.ok(ids.includes('fb-test-sync-3b'), 'Should include retryable with past nextRetryAt');
  assert.ok(!ids.includes('fb-test-sync-3c'), 'Should exclude future retryable');
  assert.ok(!ids.includes('fb-test-sync-3d'), 'Should exclude sent');
});

test('FS4_recoverStuckSyncing_resets_to_pending', async () => {
  await feedbackOutbox.submitFeedback({
    feedbackId: 'fb-test-sync-4',
    userInput: { issueTitle: 'Stuck' },
  });
  await feedbackOutbox.updateSyncMeta('fb-test-sync-4', { syncStatus: 'syncing' });

  const recovered = await feedbackOutbox.recoverStuckSyncing();
  // There may be other stuck records from previous tests in the shared temp dir
  assert.ok(recovered >= 1, `Expected at least 1 recovered, got ${recovered}`);

  const record = await feedbackOutbox.getRecord('fb-test-sync-4');
  assert.equal(record.syncStatus, 'pending');
});

test('FS5_computeNextRetryAt_exponential_backoff', () => {
  for (const [attempt,delay] of [[0,30_000],[1,60_000],[5,960_000],[10,3_600_000]]) {
    const before=Date.now();
    const actual=new Date(computeNextRetryAt(attempt)).getTime();
    const after=Date.now();
    assert.ok(actual>=before+delay&&actual<=after+delay,`Backoff ${attempt} must be ${delay}ms within the observed clock interval`);
  }
});

test('FS6_classifyError_network_errors', () => {
  const network = classifyError(new Error('ECONNREFUSED'));
  assert.equal(network.type, 'retryable');
  assert.equal(network.code, 'relay_unreachable');
  assert.equal(network.userAction, 'retry');

  const dns = classifyError(new Error('ENOTFOUND open.feishu.cn'));
  assert.equal(dns.type, 'retryable');
  assert.equal(dns.code, 'relay_unreachable');
  assert.equal(dns.reasonKind, 'dns');
});

test('FS7_classifyError_feishu_errors', () => {
  const rateLimited = { feishuError: { type: 'retryable', code: 'rate_limited', message: 'Too many requests' } };
  assert.equal(classifyError(rateLimited).code, 'rate_limited');

  const authFailed = { feishuError: { type: 'terminal', code: 'auth_failed', message: 'Bad app_id' } };
  assert.equal(classifyError(authFailed).code, 'auth_failed');
});

test('FS8_fieldMapper_maps_payload_correctly', () => {
  const record = {
    syncStatus: 'pending',
    payload: {
      feedbackId: 'fb-123',
      createdAt: '2026-05-16T00:00:00Z',
      userInput: {
        issueTitle: 'Test title',
        actualBehavior: 'Something broke',
        feedbackMode: 'context-with-logs',
        severity: 'high',
      },
      environment: {
        appVersion: '1.0.0',
        platform: 'darwin',
        activeRuntimeDriver: 'direct-api',
        activeProviderType: 'anthropic',
        activeModel: 'claude-sonnet',
      },
      novelContext: { activeNovelId: 'novel-1' },
      editorContext: { activeChapterName: 'chapter-1.md' },
      chatContext: {
        activeThread: { id: 'thread-1' },
        currentSessionId: 'session-1',
      },
      errors: {
        latestUiError: 'UI error message',
        latestMainProcessError: { message: 'Main process error' },
        latestChatAgentError: { message: 'Chat agent error' },
      },
    },
  };

  const fields = fieldMapper.toBitableFields(record);

  assert.equal(fields.feedbackId, 'fb-123');
  assert.equal(fields.createdAt, '2026-05-16 08:00:00 +08:00');
  assert.equal(fields.issueTitle, 'Test title');
  assert.equal(fields.severity, 'high');
  assert.equal(fields.platform, 'darwin');
  assert.equal(fields.activeNovelId, 'novel-1');
  assert.equal(fields.activeThreadId, 'thread-1');
  assert.ok(fields.payloadJson);
  assert.ok(JSON.parse(fields.payloadJson));
});

test('FS9_syncLock_acquire_release', () => {
  syncLock.clearAll();

  assert.equal(syncLock.acquire('key1'), true);
  assert.equal(syncLock.acquire('key1'), false);
  assert.equal(syncLock.isLocked('key1'), true);

  syncLock.release('key1');
  assert.equal(syncLock.isLocked('key1'), false);
  assert.equal(syncLock.acquire('key1'), true);
});

test('FS10_fieldMapper_attachment_field', () => {
  const result = fieldMapper.toAttachmentField(['token-a', 'token-b']);
  assert.deepEqual(result, [{ file_token: 'token-a' }, { file_token: 'token-b' }]);
});


const { FeedbackSyncWorker } = require('../src/main/sync/feedbackSyncWorker');

function createOfflineSessionManager() {
  const state = {
    connectionAttempts: 0,
    sessionManager: {
      async getRelayBaseUrl() {
        state.connectionAttempts += 1;
        throw new Error('ECONNREFUSED: real network disabled in test');
      },
      async getAccessToken() {
        throw new Error('Real network disabled in test');
      },
    },
  };
  return state;
}

test('FS11_manualRetry_countsConnectionFailureFromResetCount', async () => {
  const feedbackId = 'fb-test-sync-11';
  await feedbackOutbox.submitFeedback({
    feedbackId,
    userInput: { issueTitle: 'Manual retry count' },
  });
  await feedbackOutbox.updateSyncMeta(feedbackId, {
    syncStatus: 'failed_terminal',
    retryCount: 10,
    nextRetryAt: '2099-01-01T00:00:00.000Z',
    lastError: 'Max retries exceeded',
    lastErrorCode: 'max_retries',
  });

  const offline = createOfflineSessionManager();
  const worker = new FeedbackSyncWorker({ sessionManager: offline.sessionManager });
  const result = await worker.retryRecord(feedbackId);

  assert.deepEqual(result, { ok: true });
  const record = await feedbackOutbox.getRecord(feedbackId);
  assert.equal(record.syncStatus, 'retryable_failed');
  assert.equal(record.retryCount, 1);
  assert.equal(record.lastErrorCode, 'relay_unreachable');
  assert.ok(record.nextRetryAt);
  assert.equal(offline.connectionAttempts, 1);
});

test('FS17_rendererLogPolicy_preservesPayloadAcrossRetryAndScheduledSync', async () => {
  const { RelayClient } = require('../src/main/sync/relayClient');
  const privateMarker = 'PRIVATE_STRUCTURED_RENDERER_REASONING_FS17', publicMarker = 'PUBLIC_ORDINARY_RENDERER_LOG_FS17';
  const serializedReasoning = JSON.stringify({ type: 'reasoning', text: privateMarker });
  const cases = ['retry', 'scheduled'].map((mode) => ({ id: `fb-test-sync-17-${mode}`, mode }));
  const captured = new Map();
  const originalCreateRecord = RelayClient.prototype.createRecord;
  RelayClient.prototype.createRecord = async (feedbackId, fields) => {
    captured.set(feedbackId, { fields });
    return { recordId: `remote-${feedbackId}` };
  };
  try {
    for (const testCase of cases) {
      await feedbackOutbox.submitFeedback({
        feedbackId: testCase.id,
        userInput: { issueTitle: 'sample', feedbackMode: 'context-with-logs' },
        recentLogs: { renderer: [] },
      });
      const recordPath = feedbackOutbox.feedbackPath(testCase.id);
      const seeded = JSON.parse(await fs.readFile(recordPath, 'utf8'));
      seeded.payload.recentLogs.renderer = [
        { level: 'info', source: 'renderer', message: serializedReasoning },
        { level: 'info', source: 'renderer', message: publicMarker },
      ];
      await fs.writeFile(recordPath, JSON.stringify(seeded, null, 2));
      const sessionManager = {
        async getRelayBaseUrl() { return 'http://127.0.0.1:1'; },
        async getAccessToken() { throw Error('disabled'); },
      };
      const worker = new FeedbackSyncWorker({ sessionManager });
      if (testCase.mode === 'retry') await worker.retryRecord(testCase.id);
      else await worker._processRecord(await feedbackOutbox.getRecord(testCase.id));
      const { fields } = captured.get(testCase.id);
      assert.equal(String(fields.payloadJson).includes(privateMarker), false);
      assert.ok(String(fields.payloadJson).includes(publicMarker));
      const persisted = JSON.parse(await fs.readFile(recordPath, 'utf8'));
      assert.deepEqual(persisted.payload, seeded.payload);
      assert.equal((await feedbackOutbox.getRecord(testCase.id)).syncStatus, 'sent');
    }
  } finally {
    RelayClient.prototype.createRecord = originalCreateRecord;
  }
});

test('FS12_staleScanRecord_doesNotOverwriteSentRecordOnConfigFailure', async () => {
  const feedbackId = 'fb-test-sync-12';
  await feedbackOutbox.submitFeedback({
    feedbackId,
    userInput: { issueTitle: 'Stale sent record' },
  });
  const staleRecord = await feedbackOutbox.getRecord(feedbackId);
  await feedbackOutbox.updateSyncMeta(feedbackId, {
    syncStatus: 'sent',
    retryCount: 2,
    lastSendSucceededAt: '2026-05-16T00:00:00.000Z',
  });
  const sentRecord = await feedbackOutbox.getRecord(feedbackId);

  const offline = createOfflineSessionManager();
  const worker = new FeedbackSyncWorker({ sessionManager: offline.sessionManager });
  await worker._processRecord(staleRecord);

  assert.deepEqual(await feedbackOutbox.getRecord(feedbackId), sentRecord);
  assert.equal(offline.connectionAttempts, 0);
});

test('FS13_scheduledProcessing_skipsTerminalSyncingAndFutureRecords', async () => {
  const cases = [
    ['fb-test-sync-13-terminal', 'failed_terminal', null],
    ['fb-test-sync-13-syncing', 'syncing', null],
    ['fb-test-sync-13-future', 'retryable_failed', '2099-01-01T00:00:00.000Z'],
  ];
  const offline = createOfflineSessionManager();
  const worker = new FeedbackSyncWorker({ sessionManager: offline.sessionManager });

  for (const [feedbackId, syncStatus, nextRetryAt] of cases) {
    await feedbackOutbox.submitFeedback({
      feedbackId,
      userInput: { issueTitle: `Skip ${syncStatus}` },
    });
    await feedbackOutbox.updateSyncMeta(feedbackId, {
      syncStatus,
      retryCount: 3,
      nextRetryAt,
      lastError: 'Existing error',
      lastErrorCode: 'existing_error',
    });
    const before = await feedbackOutbox.getRecord(feedbackId);

    await worker._processRecord(before);

    assert.deepEqual(await feedbackOutbox.getRecord(feedbackId), before);
  }
  assert.equal(offline.connectionAttempts, 0);
});

test('FS14_lockContention_doesNotOverwriteSyncingRecord', async () => {
  const feedbackId = 'fb-test-sync-14';
  await feedbackOutbox.submitFeedback({
    feedbackId,
    userInput: { issueTitle: 'Lock contention' },
  });
  await feedbackOutbox.updateSyncMeta(feedbackId, {
    syncStatus: 'syncing',
    retryCount: 4,
    lastError: 'Existing error',
    lastErrorCode: 'existing_error',
  });
  const before = await feedbackOutbox.getRecord(feedbackId);
  const offline = createOfflineSessionManager();
  const worker = new FeedbackSyncWorker({ sessionManager: offline.sessionManager });

  assert.equal(syncLock.acquire(feedbackId), true);
  try {
    await worker._processRecord(before);
    const result = await worker.retryRecord(feedbackId);
    assert.deepEqual(result, { ok: false, error: 'Sync in progress' });
  } finally {
    syncLock.release(feedbackId);
  }

  assert.deepEqual(await feedbackOutbox.getRecord(feedbackId), before);
  assert.equal(offline.connectionAttempts, 0);
});

test('FS15_manualRetry_allowsSyncingRecordWithoutInflightLock', async () => {
  const feedbackId = 'fb-test-sync-15';
  await feedbackOutbox.submitFeedback({
    feedbackId,
    userInput: { issueTitle: 'Orphaned syncing record' },
  });
  await feedbackOutbox.updateSyncMeta(feedbackId, {
    syncStatus: 'syncing',
    retryCount: 6,
    nextRetryAt: '2099-01-01T00:00:00.000Z',
    lastError: 'Previous attempt interrupted',
    lastErrorCode: 'interrupted',
  });

  const offline = createOfflineSessionManager();
  const worker = new FeedbackSyncWorker({ sessionManager: offline.sessionManager });
  const result = await worker.retryRecord(feedbackId);

  assert.deepEqual(result, { ok: true });
  const record = await feedbackOutbox.getRecord(feedbackId);
  assert.equal(record.syncStatus, 'retryable_failed');
  assert.equal(record.retryCount, 1);
  assert.equal(record.lastErrorCode, 'relay_unreachable');
  assert.equal(offline.connectionAttempts, 1);
});

test('FS16_startupRecovery_preservesConcurrentDeliveryAcknowledgement', async () => {
  const feedbackId = 'fb-test-sync-16';
  await feedbackOutbox.submitFeedback({
    feedbackId,
    userInput: { issueTitle: 'Recovery and delivery race' },
  });
  await feedbackOutbox.updateSyncMeta(feedbackId, { syncStatus: 'syncing' });

  const originalOpen = fs.open;
  let notifyScanRead;
  let releaseScan;
  const scanRead = new Promise((resolve) => { notifyScanRead = resolve; });
  const scanBarrier = new Promise((resolve) => { releaseScan = resolve; });
  let shouldPause = true;

  fs.open = async (file, ...args) => {
    const handle = await originalOpen(file, ...args);
    if (shouldPause && path.resolve(file) === feedbackOutbox.feedbackPath(feedbackId)) {
      shouldPause = false;
      const readFile = handle.readFile.bind(handle);
      handle.readFile = async (...readArgs) => {
        const contents = await readFile(...readArgs);
        notifyScanRead();
        await scanBarrier;
        return contents;
      };
    }
    return handle;
  };

  try {
    const recovering = feedbackOutbox.recoverStuckSyncing();
    await scanRead;
    const delivered = feedbackOutbox.updateSyncMeta(feedbackId, {
      syncStatus: 'sent',
      remoteRecordId: 'remote-delivery-16',
      lastSendSucceededAt: '2026-05-16T00:00:00.000Z',
    });
    releaseScan();
    const recovered = await recovering;
    assert.ok(recovered >= 1, `Expected at least 1 recovered, got ${recovered}`);
    await delivered;
  } finally {
    releaseScan();
    fs.open = originalOpen;
  }

  const record = await feedbackOutbox.getRecord(feedbackId);
  assert.equal(record.syncStatus, 'sent');
  assert.equal(record.remoteRecordId, 'remote-delivery-16');
  assert.equal(record.lastSendSucceededAt, '2026-05-16T00:00:00.000Z');
  const index = await feedbackOutbox.readIndex();
  assert.equal(index.items.find((item) => item.feedbackId === feedbackId).syncStatus, 'sent');
});
