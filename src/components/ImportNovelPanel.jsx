import { FactReviewDialog } from './FactReviewDialog.jsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Upload, AlertTriangle, Check, X, FolderOpen, Loader2, Sparkles, User, Globe, Book, Pen, Shield, Clock } from 'lucide-react';
import { ConflictReportPanel } from './ConflictReportPanel.jsx';

export function ImportNovelPanel({ isOpen, onClose, existingNovels, activeNovelId, initialScan, onImportComplete, onEnterMergeMode }) {
  const mana = typeof window !== 'undefined' ? window.mana : null;

  const [factReviewId, setFactReviewId] = useState(null);
  const [step, setStep] = useState('select'); // select | target | pick-dir | confirm | done | analysis | analysis-done | duplicate
  const [filePaths, setFilePaths] = useState([]);
  const [parsed, setParsed] = useState(null);
  const [targetMode, setTargetMode] = useState('new');
  const [targetNovelId, setTargetNovelId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [importResult, setImportResult] = useState(null);
  const [importRun, setImportRun] = useState(null);
  const [recoverableRuns, setRecoverableRuns] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [openingProject, setOpeningProject] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisTasks, setAnalysisTasks] = useState([]); // [{ id, label, status }, ...]
  const [analysisResult, setAnalysisResult] = useState(null);
  const [chunkProgress, setChunkProgress] = useState({ current: 0, total: 1, chunkMode: false });
  const [conflicts, setConflicts] = useState([]);
  const [conflictSummary, setConflictSummary] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [projectParentDir, setProjectParentDir] = useState('');
  const [duplicateInfo, setDuplicateInfo] = useState(null); // { isDuplicate, existingImportId, existingTitle, existingImportedAt }
  const unsubscribeRef = useRef(null);
  const runIdSetRef = useRef(null);
  const chaptersRef = useRef([]); // persist chapter data across re-renders

  const reset = useCallback(() => {
    setFactReviewId(null);
    setStep('select');
    setFilePaths([]);
    setParsed(null);
    setTargetMode('new');
    setTargetNovelId('');
    setLoading(false);
    setError('');
    setImportResult(null);
    setImportRun(null);
    setSubmitting(false);
    setOpeningProject(false);
    setCancelling(false);
    setRecoverableRuns([]);
    setAnalyzing(false);
    setAnalysisTasks([]);
    setAnalysisResult(null);
    setChunkProgress({ current: 0, total: 1, chunkMode: false });
    setConflicts([]);
    setConflictSummary(null);
    setProjectName('');
    setProjectParentDir('');
    setDuplicateInfo(null);
    if (unsubscribeRef.current) { unsubscribeRef.current(); unsubscribeRef.current = null; }
    runIdSetRef.current = null;
    chaptersRef.current = [];
  }, []);

  useEffect(() => {
    if (isOpen) {
      reset();
      if (initialScan) {
        if (initialScan.novelId !== activeNovelId) setError('扫描目标已变化，请重新选择章节');
        else handleScanExisting(initialScan);
      }
    }
  }, [isOpen, reset]);

  useEffect(() => {
    let cancelled = false;
    if (isOpen && mana?.import?.listRuns) mana.import.listRuns().then((runs) => {
      if (!cancelled) setRecoverableRuns(runs);
    }).catch((err) => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [isOpen, mana]);

  async function showCompleted(snapshot) {
    setImportRun(snapshot); setAnalyzing(false); setError('');
    const result = snapshot.result;
    // Saved authority is sufficient for the success view. Temporary material
    // and opening the editor are separate, fallible follow-up operations.
    setImportResult((prev) => ({ ...prev, importId: snapshot.importId, runId: snapshot.runId, promotedId: result?.id, title: result?.title,
      chapterCount: prev?.chapterCount ?? snapshot.checkpoints?.find((item) => item.phase === 'staged')?.chapterCount ?? chaptersRef.current.length }));
    setStep('done');
    setOpeningProject(true);
    try {
      if (result?.id) {
        await mana.novel.open(result.id);
        if (mana.config?.setApp) await mana.config.setApp({ lastNovelId: result.id });
        if (onImportComplete) await onImportComplete({ ...result, chapters: chaptersRef.current });
      }
    } finally { setOpeningProject(false); }
  }

  async function handleResumeImport() {
    if (!importRun.importId) return restoreImport(importRun.runId);
    if (importRun?.state !== 'promoting' && importRun?.error?.phase !== 'promoting') return handleStartAnalysis(importRun.runId);
    setSubmitting(true); setError('');
    try {
      const snapshot = await mana.import.resume(importRun.runId);
      setImportRun(snapshot);
      if (snapshot.state === 'completed') await showCompleted(snapshot);
      else setError(snapshot.error?.message || '提交尚未完成，请继续从检查点恢复');
    } catch (err) { setError(err.message); }
    finally { setSubmitting(false); }
  }

  async function handlePickFiles() {
    if (!mana?.import?.pickFiles) return;
    try {
      const result = await mana.import.pickFiles();
      if (!result.canceled && result.filePaths?.length > 0) {
        setFilePaths(result.filePaths);
        setError('');
      }
    } catch (err) {
      setError(err?.message || String(err));
    }
  }

  async function handleScanExisting(request = { novelId: activeNovelId }) {
    if (!request.novelId || !mana?.import?.scanExisting) return;
    setLoading(true); setError('');
    try {
      const snapshot = await mana.import.scanExisting(request.novelId, request.chapterNames ? { chapterNames: request.chapterNames } : {});
      setImportRun(snapshot);
      if (snapshot.state !== 'staged') throw new Error(snapshot.error?.message || '章节扫描准备未完成');
      setTargetMode('existing'); setTargetNovelId(request.novelId);
      setImportResult({ importId: snapshot.importId, runId: snapshot.runId });
      setStep('analysis');
      await handleStartAnalysis(snapshot.runId);
    } catch (err) { setError(err.message || String(err)); }
    finally { setLoading(false); }
  }

  async function handleParse() {
    if (!mana?.import?.parseFiles || filePaths.length === 0) return;
    setLoading(true);
    setError('');
    try {
      const result = await mana.import.parseFiles(filePaths);
      chaptersRef.current = result.chapters || [];
      setParsed(result);
      if (!projectName.trim()) {
        const fallbackTitle = result.metadata?.title
          || filePaths[0]?.split('/').pop()?.replace(/\.[^.]+$/, '')
          || '';
        setProjectName(fallbackTitle.replace(/[/\\?%*:|"<>]/g, ''));
      }

      // Check for duplicate import
      if (mana?.import?.checkDuplicate) {
        const dup = await mana.import.checkDuplicate(filePaths);
        if (dup?.isDuplicate) {
          setDuplicateInfo(dup);
          setStep('duplicate');
          setLoading(false);
          return;
        }
      }

      setStep('target');
    } catch (err) {
      setError(err?.message || String(err));
    }
    setLoading(false);
  }

  async function handleCreateStaging() {
    if (!mana?.import?.start) return;
    setLoading(true);
    setError('');
    try {
      const snapshot = await mana.import.start({
        filePaths,
        parsed,
        targetNovelId: targetMode === 'existing' ? targetNovelId : null,
        target: targetMode === 'new' ? { title: projectName.trim(), dir: getComputedProjectDir() } : null,
      });
      setImportRun(snapshot);
      if (snapshot.state === 'cancelled') { setStep('cancelled'); setLoading(false); return; }
      if (snapshot.state === 'failed' || snapshot.state === 'interrupted') throw new Error(snapshot.error?.message || '导入 staging 失败');
      const result = { importId: snapshot.importId, runId: snapshot.runId, chapterCount: parsed.chapters.length, runSnapshot: snapshot };
      setImportRun(snapshot);
      setImportResult(result);
      if (onImportComplete) onImportComplete({ ...result, chapters: chaptersRef.current });
      setStep('analysis');
      setLoading(false);
      handleStartAnalysis(snapshot.runId);
    } catch (err) {
      setError(err?.message || String(err));
      setLoading(false);
    }
  }

  const getComputedProjectDir = () => {
    const name = projectName.trim() || 'untitled';
    return projectParentDir ? `${projectParentDir}/${name}` : '';
  };

  const hasChatboxHtml = filePaths.some((fp) => /\.(?:html|htm)$/i.test(fp || ''));

  async function handlePickProjectParentDir() {
    if (!mana?.fs?.pickDirectory) { setError('文件系统 API 不可用'); return; }
    try {
      const dir = await mana.fs.pickDirectory({ title: '选择父目录（将在其中创建项目文件夹）' });
      if (dir) {
        setProjectParentDir(dir);
      }
    } catch (err) {
      setError(err?.message || String(err));
    }
  }

  async function handlePromoteToNovel(importId) {
    if (!mana?.import?.finalize || !mana?.novel?.open || !importId) return null;
    const computedDir = getComputedProjectDir();
    if (!computedDir) { setError('请先选择保存目录'); setStep('analysis-done'); return null; }
    setSubmitting(true);
    try {
      const title = projectName.trim() || parsed?.metadata?.title || filePaths[0]?.split('/').pop()?.replace(/\.[^.]+$/, '') || '导入的小说';
      const runId = importRun?.runId || importResult?.runId || (await mana.import.get(importId)).runId;
      const snapshot = await mana.import.finalize(runId, { title, dir: computedDir });
      setImportRun(snapshot);
      if (snapshot.state === 'cancelled') { setError(''); setStep('cancelled'); return null; }
      if (snapshot.state !== 'completed') throw new Error(snapshot.error?.message || '项目 promotion 未完成');
      await showCompleted(snapshot);
      return snapshot.result;
    } catch (err) {
      setError(err?.message || String(err));
      setStep('analysis-done');
      return null;
    } finally { setSubmitting(false); }
  }

  async function handleStartAnalysis(runId, retry = false, forceDomains, reviewFeedback) {
    if (!mana?.import?.resume || !runId) return;
    setAnalyzing(true);
    setError('');
    if (retry) { setFactReviewId(null); setStep('analysis'); }

    const taskDefs = [
      { id: 'characters', label: '提取角色信息' },
      { id: 'factions', label: '提取势力派系' },
      { id: 'timeline', label: '提取时间线事件' },
      { id: 'world', label: '提取世界观设定' },
      { id: 'outline', label: '提取剧情大纲' },
      { id: 'style', label: '分析文风特征' },
    ];
    setAnalysisTasks(taskDefs.map((t) => ({ ...t, status: 'pending' })));
    setChunkProgress({ current: 0, total: 1, chunkMode: false });

    try {
      // Step 1: start all subagents, get runIds
      let snapshot = retry ? (await mana.import.analyze(runId, { retry: true, forceDomains, reviewFeedback })).importRun : await mana.import.resume(runId);
      setImportRun(snapshot);
      if (snapshot.state === 'cancelled') { setStep('cancelled'); return; }
      if (snapshot.state === 'interrupted' || snapshot.state === 'failed') throw new Error(snapshot.error?.message || '分析启动失败');
      const { runIds, taskIds, chunkMode, chunkCount } = snapshot.analysis || {};
      const effectiveRunIds = runIds || [];
      const effectiveTaskIds = taskIds || [];
      if (chunkMode && chunkCount > 1) {
        setChunkProgress({ current: 0, total: chunkCount, chunkMode: true });
      }

      if (effectiveRunIds.length === 0) {
        setAnalysisTasks(taskDefs.map((t) => ({ ...t, status: 'done' })));
      }

      const runIdSet = new Set(effectiveRunIds);
      runIdSetRef.current = runIdSet;

      // Track per-task runId mapping (for single-chunk mode; chunk mode has multiple runIds per task)
      const taskRunIds = {};
      for (let i = 0; i < effectiveTaskIds.length; i++) {
        taskRunIds[effectiveRunIds[i]] = effectiveTaskIds[i];
      }

      // Track which tasks are done (deduped by taskId across chunks)
      const completedTasks = new Set();
      // Track latest chunk progress per task
      const taskChunkProgress = {};

      // Step 2: subscribe to agent:event for real-time progress
      if (mana?.runtime?.on) {
        if (unsubscribeRef.current) unsubscribeRef.current();
        const unsub = mana.runtime.on('agent:event', (payload) => {
          if (!runIdSet.has(payload.runId)) return;
          const taskId = taskRunIds[payload.runId];
          if (!taskId) return;

          const ci = payload.data?.chunkIndex ?? 0;
          const cc = payload.data?.chunkCount ?? 1;
          taskChunkProgress[taskId] = { ci, cc };

          // Update overall chunk progress
          const maxChunk = Math.max(...Object.values(taskChunkProgress).map((p) => p.ci), 0);
          setChunkProgress((prev) => ({
            ...prev,
            current: maxChunk + 1,
            total: cc,
            chunkMode: cc > 1,
          }));

          if (payload.kind === 'running' || payload.kind === 'queued') {
            setAnalysisTasks((prev) =>
              prev.map((t) => t.id === taskId ? { ...t, status: 'running' } : t)
            );
          } else if (payload.kind === 'done' || payload.kind === 'output') {
            completedTasks.add(taskId);
            setAnalysisTasks((prev) =>
              prev.map((t) => t.id === taskId ? { ...t, status: 'done', label: `${t.label}` } : t)
            );
          } else if (payload.kind === 'error') {
            completedTasks.add(taskId);
            setAnalysisTasks((prev) =>
              prev.map((t) => t.id === taskId ? { ...t, status: 'error', label: `${t.label}` } : t)
            );
          }
        });
        unsubscribeRef.current = unsub;
      }

      // Step 3: wait for finalize (blocks until all subagents finish writing results)
      snapshot = await mana.import.resume(runId);
      setImportRun(snapshot);
      if (snapshot.state === 'cancelled') { setStep('cancelled'); return; }
      if (snapshot.state !== 'review') throw new Error(snapshot.error?.message || '分析未形成可审阅检查点');
      const result = snapshot.checkpoints?.findLast?.((item) => item.phase === 'review')?.analysis
        || [...(snapshot.checkpoints || [])].reverse().find((item) => item.phase === 'review')?.analysis
        || {};
      setAnalysisResult(result);
      if (result.reviewId && result.reviewState !== 'committed') setFactReviewId(result.reviewId);

      // Mark any stragglers as done
      setAnalysisTasks((prev) =>
        prev.map((t) => completedTasks.has(t.id) ? t : { ...t, status: 'done' })
      );

      // Cleanup event subscription
      if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
      }

      // All candidates stay behind the same review and explicit commit step.
      setStep('analysis-done');
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleContinueAfterAnalysis() {
    if (factReviewId || analysisResult?.reviewState === 'review') return;
    if (targetMode === 'existing') {
      await handleDetectConflicts();
      return;
    }
    if (!importResult?.importId) return;
    const promoted = await handlePromoteToNovel(importResult.importId);
    if (!promoted?.id) return;
    setImportResult((previous) => ({ ...previous, promotedId: promoted.id }));
    setStep('done');
  }

  function handleConfirmImport() {
    if (targetMode === 'existing' && !targetNovelId) {
      setError('请选择一个现有项目');
      return;
    }
    setStep(targetMode === 'existing' ? 'confirm' : 'pick-dir');
  }

  async function restoreImport(importId) {
    if (!importId || !mana?.import?.getStaging) return;
    setLoading(true);
    setError('');
    try {
      let snapshot = await mana.import.get(importId);
      setImportRun(snapshot);
      if (snapshot.state === 'completed') { await showCompleted(snapshot); return; }
      if (snapshot.state === 'cancelled') { setStep('cancelled'); return; }
      if (!snapshot.importId) {
        setStep('analysis');
        snapshot = await mana.import.resume(snapshot.runId); setImportRun(snapshot);
        if (snapshot.state === 'cancelled') { setStep('cancelled'); return; }
        if (!snapshot.importId) { setError(snapshot.error?.message || '来源处理仍由原任务执行，请稍后从检查点恢复'); return; }
      }
      importId = snapshot.importId;
      const existing = await mana.import.getStaging(importId);
      if (existing) {
        setImportResult({ importId, chapterCount: existing.chapters?.length || 0, title: existing.novelMeta?.title });
        chaptersRef.current = existing.chapters || [];
        snapshot = await mana.import.get(snapshot.runId);
        setImportRun(snapshot);
        if (snapshot.state === 'completed') { await showCompleted(snapshot); return; }
        if (snapshot.state === 'cancelled') { setStep('cancelled'); return; }
        if (snapshot.targetNovelId) { setTargetMode('existing'); setTargetNovelId(snapshot.targetNovelId); }
        else if (snapshot.target?.dir) {
          const normalizedDir = snapshot.target.dir.replace(/\\/g, '/').replace(/\/$/, '');
          setTargetMode('new'); setProjectParentDir(normalizedDir.slice(0, normalizedDir.lastIndexOf('/')));
          setProjectName(snapshot.target.title || normalizedDir.slice(normalizedDir.lastIndexOf('/') + 1));
        }
        const pendingReviews = await mana.import.listReview(importId);
        if (pendingReviews.length) setFactReviewId(pendingReviews[0].id);
        // Recover the persisted analysis result and target, including partial status.
        const check = await mana.import.checkAnalysis(importId);
        if (check?.analyzed || snapshot.state === 'promoting' || snapshot.error?.phase === 'promoting') {
          setAnalysisResult(existing.analysis || snapshot.analysisResult || {
            characters: check.characterCount || 0,
            hasLore: check.hasLore,
            hasOutline: check.hasOutline,
            hasStyle: check.hasStyle,
          });
          setStep('analysis-done');
        } else {
          setStep('analysis');
          setLoading(false);
          handleStartAnalysis(importId);
          return;
        }
      }
    } catch (err) {
      setError(err?.message || String(err));
    }
    finally { setLoading(false); }
  }

  const handleReuseExisting = () => restoreImport(duplicateInfo?.existingImportId);

  async function handleRecreateImport() {
    if (!duplicateInfo?.existingImportId || !mana?.import?.discardStaging) return;
    setLoading(true);
    setError('');
    try {
      await mana.import.discardStaging(duplicateInfo.existingImportId);
      setDuplicateInfo(null);
      setStep('target');
    } catch (err) {
      setError(err?.message || String(err));
    }
    setLoading(false);
  }

  async function handleSkipAnalysis() {
    if (!importRun?.runId || !mana?.import?.cancel) return;
    setCancelling(true);
    try {
      const snapshot = await mana.import.cancel(importRun.runId);
      setImportRun(snapshot); setAnalyzing(false);
      if (snapshot.state === 'completed') await showCompleted(snapshot);
      else if (snapshot.state === 'cancelled') { setFactReviewId(null); setError(''); setStep('cancelled'); }
      else setError(snapshot.error?.message || '取消尚未结束，请核对提交状态');
    } catch (err) { setError(err.message); }
    finally { setCancelling(false); }
  }

  async function handleDetectConflicts() {
    if (!mana?.import?.detectConflicts || !importResult?.importId || !targetNovelId) return;
    setLoading(true);
    setError('');
    try {
      const result = await mana.import.detectConflicts(importResult.importId, targetNovelId);
      setConflicts(result.conflicts || []);
      setConflictSummary(result.summary || { critical: 0, normal: 0, minor: 0, total: 0 });
      setStep('conflict-report');
    } catch (err) {
      setError(err?.message || String(err));
    }
    setLoading(false);
  }

  async function handleDiscardImport() {
    if (!mana?.import?.discardStaging || !importResult?.importId) return;
    try {
      await mana.import.discardStaging(importResult.importId);
    } catch { /* ignore */ }
    onClose();
  }

  if (!isOpen) return null;

  // Durable terminal state wins over a local wizard step while open/config
  // callbacks are still pending. A saved project must never show a create action.
  const displayStep = importRun?.state === 'completed' ? 'done' : importRun?.state === 'cancelled' ? 'cancelled' : step;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-vscode-panel-bg border border-vscode-panel-border rounded-lg shadow-xl w-[640px] max-w-[90vw] max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-vscode-panel-border">
          <div className="flex items-center gap-2 text-gray-200">
            <Upload size={16} />
            <span className="font-semibold text-sm">导入外部小说</span>
          </div>
          <button type="button" className="text-gray-400 hover:text-white" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {error && (
            <div className="mb-3 p-2 bg-rose-500/10 border border-rose-500/30 rounded text-rose-300 flex items-center gap-1.5">
              <AlertTriangle size={12} />
              <span>{error}</span>
            </div>
          )}

          {importRun && (
            <div data-testid="import-run-snapshot" data-import-state={importRun.state} className="mb-3 p-2 bg-vscode-sidebar border border-vscode-panel-border rounded text-gray-400">
              <div className="flex items-center justify-between gap-2">
                <span>导入阶段：{importRun.state} · 检查点 {importRun.checkpoints?.length || 0}</span>
                {!submitting && !analyzing && importRun.allowedActions?.includes('resume') && ['picked', 'parsed', 'staged', 'analyzing', 'interrupted', 'failed', 'promoting', 'recovery_required'].includes(importRun.state) && (
                  <button type="button" data-testid="import-run-resume" onClick={handleResumeImport} className="text-blue-400 hover:text-blue-300">从检查点恢复</button>
                )}
                {importRun.allowedActions?.includes('cancel') && <button type="button" data-testid="import-run-cancel" disabled={cancelling} onClick={handleSkipAnalysis} className="text-amber-300">取消导入</button>}
              </div>
              {importRun.state !== 'cancelled' && importRun.error?.message && <div className="mt-1 text-rose-300">{importRun.error.message}</div>}
              {(submitting || openingProject) && <div role="status">{importRun.state === 'completed' ? '项目已保存，正在打开项目…' : '正在提交项目，请等待实际保存结果…'}</div>}
              {cancelling && <div role="status">正在核对取消与保存结果…</div>}
              {importRun.cancelOutcome === 'already_committed' && <div className="text-amber-200">取消请求到达时项目已提交；已保留正式项目与保存回执。</div>}
              {importRun.result?.receipt && <details data-testid="import-promotion-receipt"><summary>查看项目保存回执</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(importRun.result.receipt, null, 2)}</pre></details>}
            </div>
          )}

          {displayStep === 'select' && (
            <div className="space-y-3">
              {activeNovelId && <button type="button" data-testid="scan-existing-chapters" disabled={loading} onClick={() => handleScanExisting()} className="w-full rounded border border-vscode-panel-border p-2 text-blue-300 disabled:opacity-40">{loading ? '正在准备章节扫描…' : '扫描当前小说章节'}</button>}
              {recoverableRuns.length > 0 && <div className="border border-vscode-panel-border rounded p-2 space-y-2"><p>未完成的导入，可从已保存的状态继续：</p>{recoverableRuns.map((run) => <button key={run.runId} type="button" data-testid={`import-restore-${run.runId}`} className="block text-blue-300 underline" disabled={loading} onClick={() => restoreImport(run.runId)}>恢复导入：{run.target?.title || run.sourceFiles?.[0]?.split(/[/\\]/).pop() || '未命名项目'}（{run.state}）</button>)}</div>}
              <p className="text-gray-500">选择要导入的小说文件。支持 Markdown (.md)、纯文本 (.txt)、EPUB (.epub) 和 Chatbox HTML (.html) 格式，可多选。</p>
              <button
                type="button"
                onClick={handlePickFiles}
                className="w-full py-6 border-2 border-dashed border-vscode-panel-border rounded hover:border-blue-500/50 hover:bg-vscode-sidebar transition-colors flex flex-col items-center gap-2 text-gray-400"
              >
                <FolderOpen size={24} />
                <span>点击选择文件</span>
              </button>
              {filePaths.length > 0 && (
                <div className="space-y-1">
                  <div className="text-gray-400 font-medium">已选择 {filePaths.length} 个文件:</div>
                  {filePaths.map((fp, i) => (
                    <div key={i} className="flex items-center gap-1.5 text-gray-500">
                      <FileText size={12} />
                      <span className="truncate">{fp.split('/').pop()}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={filePaths.length === 0 || loading}
                  onClick={handleParse}
                  className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                  {loading && hasChatboxHtml ? '正在整理 Chatbox 对话最终稿' : '解析文件'}
                </button>
              </div>
            </div>
          )}

          {displayStep === 'target' && parsed && (
            <div className="space-y-3">
              <div className="text-gray-400">
                解析完成：共 <span className="text-white font-bold">{parsed.chapters.length}</span> 章
                {parsed.metadata?.title && (
                  <span>，标题：{parsed.metadata.title}</span>
                )}
                {parsed.metadata?.author && (
                  <span>，作者：{parsed.metadata.author}</span>
                )}
              </div>
              <p className="text-amber-300 text-xs">请核对以下正文、章节边界和版本取舍；标题识别及模型选择均需您确认。继续导入表示采用本次预览，取消可保留原项目。</p>
              {parsed.metadata?.importMeta?.notes && <p className="text-gray-400 text-xs">{parsed.metadata.importMeta.notes}</p>}
              <div className="border border-vscode-panel-border rounded p-2 max-h-64 overflow-y-auto" data-testid="import-source-preview">
                {parsed.chapters.map((ch, i) => (
                  <details key={i} className="text-gray-300 py-1">
                    <summary className="cursor-pointer">{i + 1}. {ch.title || '未分章正文'}{ch.confident === false ? '（待核对）' : ''}</summary>
                    <pre className="whitespace-pre-wrap break-words text-xs mt-2">{ch.content}</pre>
                  </details>
                ))}
                {parsed.metadata?.importMeta?.selectionAudits?.map((audit, i) => <details key={i} className="text-gray-400 text-xs">
                  <summary>版本选择依据 {i + 1}</summary>
                  {audit.decisions.map((decision, j) => <div key={j} className="mt-2 border-l border-white/10 pl-2">
                    <p>{({ select: '采用', retract: '撤回', restore: '恢复' })[decision.action]}：{audit.candidates.find(candidate => candidate.id === decision.candidateId)?.title || '正文候选'}</p>
                    {decision.evidence.map((evidence, k) => <blockquote key={k} className="whitespace-pre-wrap break-words text-gray-300">用户依据：{evidence.quote}</blockquote>)}
                  </div>)}
                  {audit.candidates.map(candidate => <details key={candidate.id} className="mt-2">
                    <summary>候选：{candidate.title || '正文'}（{audit.selected.includes(candidate.id) ? '已采用' : '未采用'}）</summary>
                    <pre className="whitespace-pre-wrap break-words">{candidate.content}</pre>
                  </details>)}
                </details>)}
              </div>
              <div className="space-y-2">
                <div className="text-gray-400 font-medium">导入目标:</div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="targetMode"
                    value="new"
                    checked={targetMode === 'new'}
                    onChange={() => { setTargetMode('new'); setTargetNovelId(''); setProjectParentDir(''); setError(''); }}
                  />
                  <span className="text-gray-300">创建为新项目</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="targetMode"
                    value="existing"
                    checked={targetMode === 'existing'}
                    onChange={() => { setTargetMode('existing'); setError(''); }}
                  />
                  <span className="text-gray-300">导入到现有项目</span>
                </label>
                {targetMode === 'existing' && (
                  <select
                    className="w-full bg-vscode-sidebar border border-vscode-panel-border rounded px-2 py-1.5 text-gray-200"
                    value={targetNovelId}
                    onChange={(e) => setTargetNovelId(e.target.value)}
                  >
                    <option value="">-- 选择项目 --</option>
                    {existingNovels?.map((n) => (
                      <option key={n.id} value={n.id}>{n.title}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setStep('select')} className="px-3 py-1.5 text-gray-400 hover:text-gray-200">上一步</button>
                <button type="button" onClick={handleConfirmImport} className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600">下一步</button>
              </div>
            </div>
          )}

          {displayStep === 'duplicate' && duplicateInfo && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded p-3">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">检测到重复导入</div>
                  <div className="text-amber-300/80 mt-1">
                    此文件已于 <span className="text-white">{new Date(duplicateInfo.existingImportedAt).toLocaleString()}</span> 导入过。
                    项目名：<span className="text-white">{duplicateInfo.existingTitle || '导入的小说'}</span>
                  </div>
                  <div className="text-amber-300/60 mt-1 text-[11px]">
                    你可以选择复用已有的分析结果，或重新导入（旧项目将被标记为废弃）。
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setStep('select')} className="px-3 py-1.5 text-gray-400 hover:text-gray-200">取消</button>
                <button
                  type="button"
                  onClick={handleRecreateImport}
                  disabled={loading}
                  className="px-3 py-1.5 text-gray-300 hover:text-white border border-vscode-panel-border rounded hover:bg-vscode-sidebar"
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                  重新导入
                </button>
                <button
                  type="button"
                  onClick={handleReuseExisting}
                  disabled={loading}
                  className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600 disabled:opacity-40 flex items-center gap-1"
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                  复用已有结果
                </button>
              </div>
            </div>
          )}

          {displayStep === 'pick-dir' && (
            <div className="space-y-3">
              <div className="text-gray-400">项目名称与保存位置：</div>
              <div>
                <label className="text-gray-500 text-[11px]">项目名称</label>
                <input
                  type="text"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value.replace(/[/\\?%*:|"<>]/g, ''))}
                  placeholder="输入项目名称"
                  className="w-full bg-vscode-sidebar border border-vscode-panel-border rounded px-2 py-1.5 text-sm text-gray-200 outline-none focus:border-blue-500 mt-0.5"
                />
              </div>
              <div>
                <label className="text-gray-500 text-[11px]">父目录（将在其中创建项目文件夹）</label>
                <button
                  type="button"
                  onClick={handlePickProjectParentDir}
                  className="w-full mt-0.5 py-3 border-2 border-dashed border-vscode-panel-border rounded hover:border-blue-500/50 hover:bg-vscode-sidebar transition-colors flex flex-col items-center gap-1.5 text-gray-400"
                >
                  <FolderOpen size={18} />
                  <span className="text-xs">{projectParentDir ? '切换父目录' : '选择父目录'}</span>
                </button>
              </div>
              {projectParentDir && projectName.trim() && (
                <div className="text-green-400 text-xs flex items-center gap-1">
                  <Check size={12} /> 项目将创建在:
                  <span className="text-gray-400 ml-1 break-all">{getComputedProjectDir()}/</span>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setStep('target')} className="px-3 py-1.5 text-gray-400 hover:text-gray-200">上一步</button>
                <button
                  type="button"
                  onClick={handleCreateStaging}
                  disabled={!projectParentDir || !projectName.trim() || loading}
                  className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600 disabled:opacity-40 flex items-center gap-1"
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                  开始导入并分析
                </button>
              </div>
            </div>
          )}

          {displayStep === 'confirm' && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded p-3">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">警告：可能出现冲突</div>
                  <div className="text-amber-300/80 mt-1">
                    将外部小说导入到现有项目时，可能会出现人设、世界观、大纲等方面的冲突。导入后系统会自动检测冲突并进入合并模式。
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setStep('target')} className="px-3 py-1.5 text-gray-400 hover:text-gray-200">取消</button>
                <button
                  type="button"
                  onClick={handleCreateStaging}
                  disabled={loading}
                  className="px-3 py-1.5 bg-amber-700 text-white rounded hover:bg-amber-600 disabled:opacity-40 flex items-center gap-1"
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                  确认导入并自动分析
                </button>
              </div>
            </div>
          )}

          {displayStep === 'analysis' && (
            <div className="space-y-4">
              <div className="text-gray-200 font-semibold flex items-center gap-2">
                <Sparkles size={16} />
                AI 分析中...
              </div>
              {chunkProgress.chunkMode && (
                <div className="text-blue-400 text-xs font-medium">
                  文本较长，正在分片分析：第 {chunkProgress.current}/{chunkProgress.total} 片
                </div>
              )}
              <div className="text-gray-500">
                正在并行分析导入的小说内容，分别提取角色、势力、时间线、世界观、大纲和文风信息。
              </div>
              <div className="bg-vscode-sidebar rounded p-3 space-y-1 border border-vscode-panel-border">
                {analysisTasks.map((t) => {
                  const colors = {
                    pending: 'text-gray-500',
                    running: 'text-blue-400',
                    done: 'text-green-400',
                    error: 'text-rose-400',
                  };
                  const icons = { characters: User, factions: Shield, timeline: Clock, world: Globe, outline: Book, style: Pen };
                  const Icon = icons[t.id] || Sparkles;
                  return (
                    <div key={t.id} className={`flex items-center gap-2 py-1 ${colors[t.status] || 'text-gray-500'}`}>
                      {t.status === 'running' ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : t.status === 'done' ? (
                        <Check size={14} />
                      ) : (
                        <Icon size={14} />
                      )}
                      <span className="text-xs">{t.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between">
                <button type="button" onClick={handleSkipAnalysis} className="px-3 py-1.5 text-gray-500 hover:text-gray-300">取消导入</button>
              </div>
            </div>
          )}

          {!['done', 'cancelled'].includes(displayStep) && factReviewId && importResult?.importId && <FactReviewDialog api={mana.import} ownerId={importResult.importId} reviewId={factReviewId} retryDomains={analysisResult?.domains?.some(d => d.status !== 'complete') ? [] : ['characters']} onRetry={options => handleStartAnalysis(importRun.runId, true, options.forceDomains, options.reviewFeedback)} retryLabel={analysisResult?.domains?.some(d => d.status !== 'complete') ? '重试未完成的分析' : '重新核对资料'} onComplete={async (r) => {
            setFactReviewId(null);
            if (r.state === 'cancelled') { setError('候选事实已拒绝，继续导入将保留原资料。'); }
            const pending = await mana.import.listReview(importResult.importId);
            if (pending.length) setFactReviewId(pending[0].id);
            else { const staged = await mana.import.getStaging(importResult.importId); setAnalysisResult((prev) => ({ ...prev, ...(staged.analysis || {}), reviewState: r.state })); }
          }} />}
          {displayStep === 'analysis-done' && importResult && (
            <div className="space-y-3">
              <div className={`flex items-center gap-2 ${analysisResult?.status === 'partial' ? 'text-amber-300' : 'text-green-400'}`}>
                <Check size={16} />
                <span className="font-semibold">{analysisResult?.reviewState === 'review' ? 'AI 候选已生成，等待逐项审阅' : analysisResult?.status === 'partial' ? 'AI 分析部分完成，等待审阅' : 'AI 分析完成'}</span>
              </div>
              {analysisResult?.status === 'partial' && (
                <div className="text-amber-300 text-xs border border-amber-800 p-3 rounded" data-testid="import-partial-analysis">
                  分析仅部分完成。未完整的类别保留原资料；请审阅后决定是否继续导入。
                  {analysisResult.domains?.some(d => d.status !== 'complete') && <button type="button" disabled={analyzing} className="block underline" onClick={() => handleStartAnalysis(importRun.runId, true)}>重试未完成的分析</button>}
                  {analysisResult.reviewState === 'review' && <button type="button" className="underline" onClick={() => setFactReviewId(analysisResult.reviewId)}>继续逐项审阅候选事实</button>}
                  {(analysisResult.domains || []).filter((d) => d.status !== 'complete').map((d) => (
                    <div key={d.taskId}>{{ characters: '角色', factions: '势力', timeline: '时间线', world: '世界观', outline: '大纲', style: '文风' }[d.taskId] || d.taskId}: {d.status === 'failed' ? '失败' : '部分结果'} {(d.errors || []).map((e) => e.error).join('；')}</div>
                  ))}
                </div>
              )}
              {analysisResult?.chunkMode && (
                <div className="text-blue-400 text-xs">
                  分片分析完成：共 {analysisResult?.chunkCount} 片结果已合并
                </div>
              )}
              <div className="bg-vscode-sidebar rounded p-3 border border-vscode-panel-border space-y-1">
                {[
                  ['characters', '角色', `${analysisResult?.characters || 0} 个`],
                  ['factions', '势力', `${analysisResult?.factions || 0} 个`],
                  ['timeline', '时间线', `${analysisResult?.timeline || 0} 条事件`],
                  ['world', '世界观', `${analysisResult?.lore || 0} 字符`],
                  ['outline', '大纲', `${analysisResult?.outline || 0} 字符`],
                  ['style', '文风', `${analysisResult?.style || 0} 字符`],
                ].map(([id, label, count]) => {
                  const status = analysisResult?.domains?.find((domain) => domain.taskId === id)?.status;
                  const failed = status === 'failed', partial = status === 'partial';
                  const Icon = failed || partial ? AlertTriangle : Check;
                  return <div key={id} className={`${failed ? 'text-rose-300' : partial ? 'text-amber-300' : 'text-gray-300'} flex items-center gap-2 text-xs`}>
                    <Icon size={12} /> {label}: {failed ? '分析失败，保留原资料' : partial ? '部分结果，保留原资料' : count}
                  </div>;
                })}
              </div>
              {targetMode === 'existing' ? (
                <button
                  type="button"
                  onClick={handleContinueAfterAnalysis}
                  disabled={submitting || loading || !!factReviewId || analysisResult?.reviewState === 'review' || importRun?.state === 'cancelled'}
                  className="w-full px-3 py-1.5 bg-amber-700 text-white rounded hover:bg-amber-600 disabled:opacity-40"
                >
                  {loading ? '检测中...' : '继续 → 冲突检测与合并模式'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleContinueAfterAnalysis}
                  disabled={submitting || loading || !!factReviewId || analysisResult?.reviewState === 'review' || importRun?.state === 'cancelled'}
                  className="w-full px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600"
                >
                  审阅后创建项目
                </button>
              )}
            </div>
          )}

          {displayStep === 'done' && importResult && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-green-400">
                <Check size={16} />
                <span className="font-semibold">导入成功</span>
              </div>
              <div className="text-gray-400 space-y-1">
                <div>共 <span className="text-white">{importResult.chapterCount}</span> 章已成功导入。</div>
                {!importRun?.targetNovelId && (importRun?.result?.id || importResult.promotedId) ? (
                  <div>
                    新项目「<span className="text-white">{importRun?.result?.title || importResult.title || parsed?.metadata?.title || '导入的小说'}</span>」已创建，保存结果见回执；可以在编辑器中查看和编辑章节内容。
                  </div>
                ) : (importRun?.targetNovelId || targetMode === 'existing') ? (
                  <div>
                    项目资料已保存，保存结果见本次回执。
                  </div>
                ) : (
                  <div>
                    临时项目已创建，文案已更新，请关闭窗口后查看。
                  </div>
                )}
              </div>
              <p className="text-gray-400 text-xs">需要联网补全人设时，可到角色卡单独或批量启动。</p>
              <div className="flex justify-end gap-3">
                {importRun?.result?.id && <button type="button" disabled={loading || submitting || openingProject} onClick={async () => {
                  setLoading(true);
                  try { await showCompleted(importRun); } catch (err) { setError(err.message); } finally { setLoading(false); }
                }} className="text-blue-300 disabled:opacity-40">打开已保存项目</button>}
                <button type="button" disabled={loading || submitting || openingProject} onClick={() => { onClose(); }} className="px-3 py-1.5 bg-blue-700 text-white rounded hover:bg-blue-600 disabled:opacity-40">完成</button>
              </div>
            </div>
          )}
          {displayStep === 'cancelled' && <div className="space-y-3" data-testid="import-cancelled"><p>导入已取消，未创建正式项目。暂存资料仍保留，可重新发起一次导入。</p><button type="button" onClick={onClose}>关闭</button></div>}

          {displayStep === 'conflict-report' && conflictSummary && (
            <ConflictReportPanel
              conflicts={conflicts}
              summary={conflictSummary}
              onMerge={() => {
                onClose();
                if (onEnterMergeMode && importResult?.importId && targetNovelId) {
                  onEnterMergeMode(importResult.importId, targetNovelId);
                }
              }}
              onDiscard={handleDiscardImport}
            />
          )}
        </div>
      </div>
    </div>
  );
}
