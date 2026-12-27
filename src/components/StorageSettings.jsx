import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/LanguageContext.jsx';
import { useAppSettingsForm } from '@/hooks/useAppSettingsForm.js';
import { BYTES_PER_MB, quotaBytesFromMB, quotaMBForInput, quotaMBForSave } from '../domain/storageQuota.mjs';
import { HardDrive, Trash2 } from 'lucide-react';

async function loadStorageSettings() {
  const cfg = await window.mana.config.getApp();
  return {
    chatMaxMB: cfg.storageQuota.chatHistoryMaxMB,
    offlineMaxMB: cfg.storageQuota.offlineLogMaxMB,
  };
}

function saveStorageSettings(values) {
  return window.mana.config.setApp({
    storageQuota: {
      chatHistoryMaxMB: quotaMBForSave(values.chatMaxMB),
      offlineLogMaxMB: quotaMBForSave(values.offlineMaxMB),
    },
  });
}

export function StorageSettings() {
  const { t } = useI18n();
  const mana = typeof window !== 'undefined' ? window.mana : null;
  const { draft, ready, saving, saved, error, update, submit } = useAppSettingsForm({
    load: loadStorageSettings,
    save: saveStorageSettings,
  });
  const [chatStats, setChatStats] = useState({ totalBytes: 0, threadCount: 0 });
  const [offlineStats, setOfflineStats] = useState({ totalBytes: 0 });
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const disabled = !ready || saving;

  useEffect(() => {
    mountedRef.current = true;
    loadStats();
    return () => { mountedRef.current = false; };
  }, []);

  async function loadStats() {
    if (!mountedRef.current) return;
    setLoading(true);
    try {
      let nextChatStats = { totalBytes: 0, threadCount: 0 };
      let nextOfflineStats = { totalBytes: 0 };
      if (mana?.chatHistory?.getStorageStats) {
        nextChatStats = await mana.chatHistory.getStorageStats() || nextChatStats;
      }
      if (mana?.offlineLog?.getStorageStats) {
        nextOfflineStats = await mana.offlineLog.getStorageStats() || nextOfflineStats;
      }
      if (!mountedRef.current) return;
      setChatStats(nextChatStats);
      setOfflineStats(nextOfflineStats);
    } catch (err) {
      if (mountedRef.current) console.error('[StorageSettings] loadStats failed', err);
    }
    if (mountedRef.current) setLoading(false);
  }

  const onEnforceChat = async () => {
    if (!ready || saving || !mana?.chatHistory) return;
    try {
      const r = await mana.chatHistory.enforceQuota(quotaBytesFromMB(draft.chatMaxMB));
      await loadStats();
      if (mountedRef.current) window.alert(`已清理 ${r.deleted} 个旧对话`);
    } catch (err) {
      console.error('[StorageSettings] enforce chat quota failed', err);
    }
  };

  const onEnforceOffline = async () => {
    if (!ready || saving || !mana?.offlineLog) return;
    try {
      const r = await mana.offlineLog.enforceQuota(quotaBytesFromMB(draft.offlineMaxMB));
      await loadStats();
      if (mountedRef.current) window.alert(`已清理 ${r.deleted} 个旧日志文件`);
    } catch (err) {
      console.error('[StorageSettings] enforce offline quota failed', err);
    }
  };

  const fmtMB = (bytes) => (bytes / BYTES_PER_MB).toFixed(2);

  return (
    <div className="text-xs space-y-4 max-w-xl">
      <p className="text-gray-500">
        配置对话历史与离线操作日志的存储上限。超出上限时，最久远的记录会被自动删除，直到实际占用不高于设定值的 90%。
      </p>

      {/* Chat History Quota */}
      <div className="border border-vscode-panel-border rounded p-3 space-y-3">
        <div className="flex items-center gap-2 text-gray-300 font-semibold">
          <HardDrive size={14} />
          <span>对话历史存储</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex flex-col gap-1 flex-1">
            <span className="text-gray-500">最大存储空间 (MB)</span>
            <input
              type="number"
              min={10}
              className="bg-vscode-sidebar border border-vscode-panel-border rounded px-2 py-1.5 text-gray-200"
              value={quotaMBForInput(draft?.chatMaxMB)}
              disabled={disabled}
              onChange={(e) => update({ chatMaxMB: parseInt(e.target.value) || 0 })}
            />
          </label>
          <div className="text-gray-500">
            当前占用:{' '}
            <span className="text-gray-300">
              {loading ? '...' : `${fmtMB(chatStats.totalBytes)} MB (${chatStats.threadCount} 个对话)`}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="flex items-center gap-1 text-rose-400 hover:text-rose-300"
          onClick={onEnforceChat}
          disabled={disabled}
        >
          <Trash2 size={12} />
          立即清理超出上限的对话
        </button>
      </div>

      {/* Offline Log Quota */}
      <div className="border border-vscode-panel-border rounded p-3 space-y-3">
        <div className="flex items-center gap-2 text-gray-300 font-semibold">
          <HardDrive size={14} />
          <span>离线操作日志存储</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex flex-col gap-1 flex-1">
            <span className="text-gray-500">最大存储空间 (MB)</span>
            <input
              type="number"
              min={10}
              className="bg-vscode-sidebar border border-vscode-panel-border rounded px-2 py-1.5 text-gray-200"
              value={quotaMBForInput(draft?.offlineMaxMB)}
              disabled={disabled}
              onChange={(e) => update({ offlineMaxMB: parseInt(e.target.value) || 0 })}
            />
          </label>
          <div className="text-gray-500">
            当前占用:{' '}
            <span className="text-gray-300">
              {loading ? '...' : `${fmtMB(offlineStats.totalBytes)} MB`}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="flex items-center gap-1 text-rose-400 hover:text-rose-300"
          onClick={onEnforceOffline}
          disabled={disabled}
        >
          <Trash2 size={12} />
          立即清理超出上限的日志
        </button>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600"
          onClick={submit}
          disabled={disabled}
        >
          {saved ? '已保存' : '保存设置'}
        </button>
        {error && <span role="alert" className="text-rose-400">{error}</span>}
      </div>
    </div>
  );
}
