'use strict';

const appConfig = require('../store/appConfig');
const feedbackOutbox = require('../store/feedbackOutbox');
const syncLock = require('./syncLock');
const fieldMapper = require('../feishu/fieldMapper');
const { RelayClient } = require('./relayClient');
const { getSessionManager } = require('../license/sessionManager');
const { normalizeAppError } = require('../appError');

const MAX_RETRIES = 10;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 3_600_000;
const SCAN_INTERVAL_MS = 60_000;

function computeNextRetryAt(retryCount) {
  const delay = Math.min(BASE_DELAY_MS * Math.pow(2, retryCount), MAX_DELAY_MS);
  return new Date(Date.now() + delay).toISOString();
}

function classifyError(err) {
  if (['feedback_path_invalid', 'feedback_id_invalid', 'ELOOP'].includes(err?.code)) {
    return { type: 'terminal', retryable: false, code: 'feedback_path_invalid', message: err.message, userAction: 'none' };
  }
  const normalized = err?.appError || err?.relayError || err?.feishuError || normalizeAppError(err, { domain: 'relay', phase: 'feedback_sync' });
  return { ...normalized, type: normalized.retryable === false ? 'terminal' : 'retryable' };
}

class FeedbackSyncWorker {
  constructor(options = {}) {
    this._sessionManager = options.sessionManager || getSessionManager();
    this._run = null;
  }

  start() {
    if (this._run) return;
    const run = { scan: null, rescan: false };
    this._run = run;
    this._recoverStuckRecords();
    const tick = () => this._run === run && this.triggerSync();
    run.initial = setTimeout(tick, 5_000);
    run.interval = setInterval(tick, SCAN_INTERVAL_MS);
  }

  stop() {
    const run = this._run;
    if (!run) return;
    this._run = null;
    clearTimeout(run.initial);
    clearInterval(run.interval);
  }

  async triggerSync() {
    const run = this._run;
    if (!run) return;
    if (run.scan) run.rescan = true;
    else run.scan = this._scan(run);
    return run.scan;
  }

  async retryRecord(feedbackId) {
    const lockOwner = {};
    if (!syncLock.acquire(feedbackId, lockOwner)) {
      return { ok: false, error: 'Sync in progress' };
    }

    try {
      const record = await feedbackOutbox.getRecord(feedbackId);
      if (!record) return { ok: false, error: 'Record not found' };
      if (record.syncStatus === 'sent') return { ok: false, error: 'Already sent' };
      const updated = await feedbackOutbox.updateSyncMeta(feedbackId, {
        syncStatus: 'pending',
        retryCount: 0,
        nextRetryAt: null,
        lastError: null,
        lastErrorCode: null,
      });
      await this._processFreshRecord(updated);
      return { ok: true };
    } finally {
      syncLock.release(feedbackId, lockOwner);
    }
  }

  async _recoverStuckRecords() {
    try {
      const recovered = await feedbackOutbox.recoverStuckSyncing({ isActive: syncLock.isLocked });
      if (recovered > 0) {
        console.log(`[feedbackSync] Recovered ${recovered} record(s) stuck in syncing`);
      }
    } catch (err) {
      console.error('[feedbackSync] Failed to recover stuck records:', err.message);
    }
  }

  async _scan(run) {
    // A submission can arrive after the outbox snapshot. One more pass
    // covers every trigger received while processing that snapshot.
    do {
      run.rescan = false;
      try {
        const config = await appConfig.load();
        if (run !== this._run || !config.feishuSync.enabled) continue;
        const pending = await feedbackOutbox.listPendingForSync();
        if (pending.length && run === this._run) {
          console.log(`[feedbackSync] Scanning ${pending.length} pending record(s)`);
        }
        for (const record of pending) {
          if (run !== this._run) break;
          const proceed = await this._processRecord(record, run);
          if (proceed === false) break;
        }
      } catch (err) {
        console.error('[feedbackSync] Scan failed:', err.message);
      }
    } while (run === this._run && run.rescan);
    run.scan = null;
  }

  async _processRecord(record, run) {
    const feedbackId = record.feedbackId;
    const lockOwner = {};
    if (!syncLock.acquire(feedbackId, lockOwner)) return;

    try {
      let fresh;
      try {
        fresh = await feedbackOutbox.getRecord(feedbackId);
      } catch (err) {
        console.error(`[feedbackSync] Failed to read ${feedbackId}:`, err.message);
        return;
      }
      // Check after the asynchronous read and before entering syncing.
      // Once started, delivery must persist its receipt even after stop().
      if (run) {
        const config = await appConfig.load();
        if (run !== this._run || !config.feishuSync.enabled) return false;
      }
      await this._processFreshRecord(fresh);
    } catch (err) {
      console.error(`[feedbackSync] Failed to process ${feedbackId}:`, err.message);
    } finally {
      syncLock.release(feedbackId, lockOwner);
    }
  }

  async _processFreshRecord(fresh) {
    if (!fresh || !feedbackOutbox.isDueForSync(fresh)) return;

    const feedbackId = fresh.feedbackId;
    const retryCount = (fresh.retryCount || 0);
    if (retryCount >= MAX_RETRIES) {
      await feedbackOutbox.updateSyncMeta(feedbackId, {
        syncStatus: 'failed_terminal',
        lastError: 'Max retries exceeded',
        lastErrorCode: 'max_retries',
        nextRetryAt: null,
      });
      return;
    }

    await feedbackOutbox.updateSyncMeta(feedbackId, {
      syncStatus: 'syncing',
      lastSendAttemptAt: new Date().toISOString(),
    });

    let attachmentTokens = Array.isArray(fresh.remoteAttachmentTokens)
      ? [...fresh.remoteAttachmentTokens]
      : [];
    let remoteRecordId = fresh.remoteRecordId;

    try {
      const relayUrl = await this._sessionManager.getRelayBaseUrl();
      const relayClient = new RelayClient({
        relayUrl,
        getAccessToken: (scope, options) => this._sessionManager.getAccessToken(scope, options),
      });
      const screenshotAttachment = fresh.payload?.attachments?.find(
        (a) => a.kind === 'window-screenshot' && a.localPath
      );

      if (screenshotAttachment && attachmentTokens.length === 0) {
        const buffer = await feedbackOutbox.readAttachment(feedbackId, screenshotAttachment);
        const uploadResult = await relayClient.uploadAttachment(screenshotAttachment.localPath, feedbackId, buffer);
        attachmentTokens.push(uploadResult.fileToken);
        await feedbackOutbox.updateSyncMeta(feedbackId, {
          remoteAttachmentTokens: attachmentTokens,
        });
      }

      const fields = fieldMapper.toBitableFields(fresh);
      if (!remoteRecordId) {
        const createResult = await relayClient.createRecord(feedbackId, fields, attachmentTokens);
        remoteRecordId = createResult.recordId;
      } else {
        await relayClient.updateRecord(feedbackId, remoteRecordId, fields, attachmentTokens);
      }
    } catch (err) {
      const classified = classifyError(err);
      await feedbackOutbox.updateSyncMeta(feedbackId, {
        syncStatus: classified.type === 'retryable' ? 'retryable_failed' : 'failed_terminal',
        retryCount: retryCount + 1,
        nextRetryAt: classified.type === 'retryable' ? computeNextRetryAt(retryCount) : null,
        lastError: classified.message,
        lastErrorCode: classified.code,
      });
      return;
    }

    await feedbackOutbox.updateSyncMeta(feedbackId, {
      syncStatus: 'sent',
      retryCount,
      lastSendSucceededAt: new Date().toISOString(),
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      remoteRecordId,
      remoteTableId: 'relay',
      remoteAttachmentTokens: attachmentTokens,
    });

    console.log(`[feedbackSync] Sent feedback ${feedbackId} to Feishu record ${remoteRecordId}`);
  }
}

module.exports = { FeedbackSyncWorker, computeNextRetryAt, classifyError };
