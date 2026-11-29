import { useCallback, useEffect, useRef, useState } from 'react';

function getErrorMessage(error) {
  return typeof error?.message === 'string' ? error.message : String(error);
}

export function useAppSettingsForm({ load, save }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const receiptTimerRef = useRef(null);

  const clearReceiptTimer = useCallback(() => {
    if (receiptTimerRef.current !== null) {
      clearTimeout(receiptTimerRef.current);
      receiptTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    Promise.resolve().then(() => load()).then((value) => {
      if (active) setDraft(value);
    }).catch((loadError) => {
      if (active) setError(getErrorMessage(loadError));
    });
    return () => {
      active = false;
      mountedRef.current = false;
      clearReceiptTimer();
    };
  }, [clearReceiptTimer, load]);

  const update = useCallback((patch) => {
    if (savingRef.current) return;
    clearReceiptTimer();
    setDraft((current) => current === null ? null : { ...current, ...patch });
    setSaved(false);
    setError('');
  }, [clearReceiptTimer]);

  const submit = useCallback(async () => {
    if (draft === null || savingRef.current) return;
    savingRef.current = true;
    clearReceiptTimer();
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      await save(draft);
      if (!mountedRef.current) return;
      setSaved(true);
      receiptTimerRef.current = setTimeout(() => {
        receiptTimerRef.current = null;
        if (mountedRef.current) setSaved(false);
      }, 1500);
    } catch (saveError) {
      if (mountedRef.current) setError(getErrorMessage(saveError));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, [clearReceiptTimer, draft, save]);

  return { draft, ready: draft !== null, saving, saved, error, update, submit };
}
