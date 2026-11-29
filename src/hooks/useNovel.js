import { useCallback, useEffect, useState } from 'react';
import { inspectLegacySource, migrateLegacyToNovel, resumeLegacyToNovel } from '@/services/legacyMigration.js';

/**
 * Hook for the global novel list. Re-fetches when invoked directly via `refresh()`.
 */
export function useNovel(activeNovelId) {
  const mana = typeof window !== 'undefined' ? window.mana : null;
  const [novels, setNovels] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [migrationReport, setMigrationReport] = useState(null);

  const refresh = useCallback(async () => {
    if (!mana?.novel) {
      setError('mana.novel bridge unavailable');
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await mana.novel.list();
      setNovels(list || []);
      setError('');
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [mana]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!mana?.novel?.onActiveChanged) return undefined;
    const off = mana.novel.onActiveChanged(() => {
      refresh();
    });
    return () => {
      try { off(); } catch {}
    };
  }, [mana, refresh]);

  const open = useCallback(async (id) => {
    if (!mana?.novel) return null;
    const r = await mana.novel.open(id);
    await refresh();
    return r;
  }, [mana, refresh]);

  const importLegacy = useCallback(async (resume = false) => {
    if (!activeNovelId) return;
    const report = resume ? await resumeLegacyToNovel(activeNovelId)
      : await migrateLegacyToNovel(activeNovelId, { confirmed: true, source: inspectLegacySource() });
    setMigrationReport(report);
    await refresh();
    return report;
  }, [activeNovelId, refresh]);

  const close = useCallback(async () => {
    if (!mana?.novel) return;
    await mana.novel.close();
    await refresh();
  }, [mana, refresh]);

  const create = useCallback(async ({ title, dir }) => {
    if (!mana?.novel) return null;
    const r = await mana.novel.create({ title, dir });
    await refresh();
    return r;
  }, [mana, refresh]);

  const importExisting = useCallback(async (dir, createIfMissing = false) => {
    if (!mana?.novel) return null;
    const r = await mana.novel.importExisting(dir, createIfMissing);
    await refresh();
    return r;
  }, [mana, refresh]);

  const remove = useCallback(async (id) => {
    if (!mana?.novel) return;
    await mana.novel.remove(id);
    await refresh();
  }, [mana, refresh]);

  return { novels, loading, error, refresh, open, close, create, importExisting, remove, migrationReport, importLegacy };
}
