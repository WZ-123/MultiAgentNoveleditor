import { styleBody } from '../domain/styleEnvelope.mjs';
import { useEffect, useRef, useState } from 'react';
import { mergeCharacterContent } from '../domain/mergeCharacter.mjs';
import { X, RotateCcw, Save } from 'lucide-react';
import { MergeFileTree } from './MergeFileTree.jsx';
import { MergeDiffView } from './MergeDiffView.jsx';
import { MergeConflictItem } from './MergeConflictItem.jsx';

// Older sessions may authorize different match targets for each character.
function mergeItems({ items = [], identityCandidates, chapterScan }) {
  return items.map(item => item.type === 'character'
    ? { ...item, chapterScan, identityCandidates: identityCandidates ?? item.identityCandidates }
    : item);
}

// A different identity has no decision yet. Both the diff and editor must
// start from the same pair that the host would resolve for that target.
function forTarget(item, target) {
  if (item?.type !== 'character' || target === (item.identityTarget || '')) return item;
  const existing = item.identityCandidates.find(candidate => candidate.id === target);
  const id = existing?.id || item.independentCharacterId;
  return {
    ...item, identityTarget: target || null, status: 'pending', userNote: '', resolution: null, resolvedContent: null,
    leftContent: mergeCharacterContent(item.importedCard, id, existing?.card, item.chapterScan),
    rightContent: existing ? JSON.stringify(existing.card, null, 2) : '',
  };
}

export function ImportMergePanel(props) {
  return <MergeSession key={JSON.stringify([props.importId, props.novelId])} {...props} />;
}

function MergeSession({ importId, novelId, onClose }) {
  const mana = typeof window !== 'undefined' ? window.mana : null;

  const [sessionId, setSessionId] = useState(null);
  const [items, setItems] = useState([]);
  const [identityChoices, setIdentityChoices] = useState({});
  const [drafts, setDrafts] = useState({});
  const [activeItemId, setActiveItemId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingChoices, setPendingChoices] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [aiItems, setAiItems] = useState([]);
  const session = useRef({ tail: Promise.resolve(), pending: 0, ai: new Map() }).current;
  const report = err => { if (!session.closed) setError(err?.message || String(err)); };

  useEffect(() => {
    if (!mana?.import?.createMerge || !importId || !novelId) return;
    let live = true;
    session.closed = false;
    mana.import.createMerge(importId, novelId, { sharedCharacters: true })
      .then(result => {
        if (!live) return;
        setSessionId(result.sessionId);
        setItems(mergeItems(result));
        setActiveItemId(result.items?.[0]?.id || null);
      })
      .catch(err => { if (live) report(err); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; session.closed = true; session.ai.clear(); };
  }, [importId, novelId, mana]);

  // Only the currently selected target can block submission. An unfinished
  // draft for an alternative identity stays available if the user returns.
  const targetFor = item => identityChoices[item?.id] ?? item?.identityTarget ?? '';
  const reviewItems = items.map(item => {
    const target = targetFor(item);
    const draft = drafts[JSON.stringify([item.id, target])];
    return target !== (item.identityTarget || '') || draft?.editing || draft?.failed
      ? { ...item, status: 'pending' } : item;
  });
  const needsChoice = reviewItems.some((item, index) => item !== items[index]);
  const summary = {
    total: reviewItems.length,
    resolved: reviewItems.filter(item => item.status === 'resolved').length,
    disputed: reviewItems.filter(item => item.status === 'disputed').length,
  };
  const current = reviewItems.find(item => item.id === activeItemId);
  const target = targetFor(current);
  const activeItem = forTarget(current, target);
  const draftKey = JSON.stringify([activeItemId, target]);
  const draft = drafts[draftKey];
  const note = draft?.note ?? activeItem?.userNote ?? '';
  const invalidateAI = id => {
    if (id === undefined) session.ai.clear();
    else session.ai.delete(id);
    setAiItems([...session.ai.keys()]);
  };
  const changeDraft = changes => {
    if (session.ai.has(activeItemId)) invalidateAI(activeItemId);
    setDrafts(old => ({ ...old, [draftKey]: { id: activeItemId, ...old[draftKey], ...changes } }));
  };

  // A reset returns a whole-session readback. Serialize it with per-item
  // writes so that an earlier response cannot replace a later decision.
  const enqueue = action => {
    if (!sessionId || session.committing || session.cancelRequested) return;
    setPendingChoices(++session.pending);
    setError('');
    session.tail = session.tail.then(() => {
      if (!session.closed && !session.cancelRequested) return action();
    }).catch(report).finally(() => {
      session.pending--;
      if (!session.closed) setPendingChoices(session.pending);
    });
    return session.tail;
  };
  const handleResolve = (decision, content) => {
    invalidateAI(activeItemId);
    return enqueue(async () => {
      let updated;
      try {
        updated = await mana.import.resolveConflict(sessionId, activeItemId, decision, {
          sharedCharacters: true, resolvedContent: content, userNote: note,
          ...(Object.hasOwn(identityChoices, activeItemId) ? { matchCharacterId: target || null } : {}),
        });
      } catch (err) {
        if (!session.closed && decision !== 'edited') setDrafts(old => ({
          ...old, [draftKey]: { id: activeItemId, ...old[draftKey], failed: true },
        }));
        throw err;
      }
      if (session.closed) return;
      setItems(prev => prev.map(item => item.id === activeItemId ? { ...item, ...updated } : item));
      // A keystroke while this receipt was in flight belongs to a newer draft.
      setDrafts(old => {
        const current = old[draftKey];
        if (!current) return old;
        if (current !== draft) return current.failed ? { ...old, [draftKey]: { ...current, failed: false } } : old;
        const { [draftKey]: saved, ...rest } = old;
        return rest;
      });
    });
  };
  const reload = async () => {
    const result = await mana.import.getMerge(sessionId, { sharedCharacters: true });
    if (!session.closed) setItems(mergeItems(result));
  };
  const handleReset = itemId => {
    invalidateAI(itemId);
    return enqueue(async () => {
      await mana.import.resetMerge(sessionId, itemId);
      if (session.closed) return;
      setDrafts(old => Object.fromEntries(Object.entries(old).filter(([key, value]) =>
        (itemId !== undefined && value.id !== itemId) || value !== drafts[key])));
      setIdentityChoices(old => Object.fromEntries(Object.entries(old).filter(([id, value]) =>
        (itemId !== undefined && id !== itemId) || value !== identityChoices[id])));
      await reload();
    });
  };

  const handleSaveExit = async () => {
    if (!sessionId || needsChoice || session.pending || session.committing || session.ai.size || session.cancelRequested) return;
    session.committing = true;
    setSaving(true);
    try {
      let failure;
      try { await mana.import.finalizeMerge(sessionId); }
      catch (err) { failure = err; }
      if (session.closed) return;
      if (session.cancelRequested) {
        const result = await mana.import.get(importId);
        if (session.closed) return;
        if (['cancelled', 'completed'].includes(result.state)) { setOutcome(result); return; }
      }
      if (!failure) { onClose(); return; }
      report(failure);
      await reload();
    } catch (err) {
      report(err);
    } finally { session.committing = false; if (!session.closed) setSaving(false); }
  };

  const handleCancel = async () => {
    invalidateAI();
    session.cancelRequested = true; setCancelling(true); setError('');
    try {
      const result = await mana.import.cancel(importId);
      if (session.closed) return;
      if (['cancelled', 'completed'].includes(result.state)) setOutcome(result);
      else { session.cancelRequested = false; setError(result.error?.message || '提交需要恢复，请核对保存结果'); }
    } catch (err) { session.cancelRequested = false; report(err); }
    finally { if (!session.closed) setCancelling(false); }
  };

  const handleAiMerge = async () => {
    const request = {};
    session.ai.set(activeItemId, request);
    setAiItems([...session.ai.keys()]);
    setError('');
    const body = text => activeItem.type === 'style' ? styleBody(text) : text;
    try {
      const merged = await mana.import.aiMerge(body(activeItem.leftContent), body(activeItem.rightContent), activeItem.type, note);
      if (session.ai.get(activeItemId) !== request) return;
      if (typeof merged !== 'string' || !merged.trim()) throw new Error('AI 合并没有有效内容，冲突仍待解决');
      return handleResolve('ai_merged', merged);
    } catch (err) {
      if (session.ai.get(activeItemId) === request) report(err);
    } finally {
      if (session.ai.get(activeItemId) === request) invalidateAI(activeItemId);
    }
  };

  if (loading) {
    return (
      <div className="fixed inset-0 z-[100] bg-vscode-bg flex items-center justify-center">
        <div className="text-gray-400 text-sm">正在创建合并会话...</div>
      </div>
    );
  }


  if (outcome) return <div className="h-full flex flex-col items-center justify-center gap-4 p-8 text-sm text-gray-300" data-testid="merge-import-outcome" data-import-state={outcome.state}>
    <p>{outcome.state === 'cancelled' ? '导入已取消，目标项目未写入本次变更。' : '项目已保存；取消请求到达提交决定之后，已保留保存回执。'}</p>
    {outcome.result?.receipt && <details className="max-w-full"><summary>查看保存回执</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(outcome.result.receipt, null, 2)}</pre></details>}
    <button onClick={onClose}>关闭合并结果</button>
  </div>;

  return (
    <div className="fixed inset-0 z-[100] bg-vscode-bg flex flex-col">
      {error && <div role="alert" className="absolute top-2 left-1/4 right-1/4 z-50 bg-red-950 border border-red-500 p-3 text-sm text-red-200">{error}<button className="ml-3 underline" onClick={() => setError('')}>继续审阅</button><button className="ml-3 underline" onClick={onClose}>关闭</button></div>}
      {/* Top bar */}
      <div className="h-10 border-b border-vscode-panel-border flex items-center px-3 shrink-0 bg-vscode-sidebar">
        <div className="flex items-center gap-2 text-sm text-gray-200 font-semibold flex-1">
          <span>合并模式</span>
          {pendingChoices > 0 && <span role="status" className="text-xs text-amber-300">正在保存审阅选择…</span>}
          {summary && (
            <span className="text-xs font-normal text-gray-500">
              已解决 {summary.resolved}/{summary.total} · 争议 {summary.disputed}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" data-testid="merge-import-cancel" disabled={cancelling} onClick={handleCancel} className="text-amber-300 text-xs">
            {cancelling ? '正在核对取消与保存结果…' : '取消本次导入'}
          </button>
          <button
            type="button"
            onClick={() => handleReset()}
            disabled={saving || cancelling}
            className="px-2 py-1 text-gray-400 hover:text-gray-200 text-xs flex items-center gap-1"
          >
            <RotateCcw size={12} />
            放弃修改
          </button>
          <button
            type="button"
            onClick={handleSaveExit}
            disabled={saving || cancelling || needsChoice || pendingChoices > 0 || aiItems.length > 0}
            className="px-3 py-1 bg-blue-700 text-white rounded hover:bg-blue-600 disabled:opacity-40 text-xs flex items-center gap-1"
          >
            {saving ? '保存中...' : <><Save size={12} /> 保存并退出</>}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-gray-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className="flex flex-1 min-h-0">
        {/* Left: File tree */}
        <div className="w-56 border-r border-vscode-panel-border overflow-y-auto shrink-0">
          <MergeFileTree
            items={reviewItems}
            activeItemId={activeItemId}
            onSelect={setActiveItemId}
            summary={summary}
          />
        </div>

        {/* Right: Diff view + conflict operations */}
        <div className="flex-1 flex flex-col min-w-0">
          {activeItem ? (
            <div className="flex-1 flex flex-col min-h-0">
              {activeItem.type === 'character' && activeItem.identityCandidates && (
                <label className="p-2 text-sm">身份匹配（同名不代表同人，选择后需提交本项取舍）
                  <select aria-label="角色身份匹配" disabled={saving || cancelling} value={target}
                    onChange={(event) => { const id = event.target.value; invalidateAI(activeItem.id); setIdentityChoices(prior => ({ ...prior, [activeItem.id]: id })); }}>
                    <option value="">保留为独立角色</option>
                    {activeItem.identityCandidates.map((candidate) => <option key={candidate.id} value={candidate.id}>确认同一人：{candidate.name} ({candidate.id})</option>)}
                  </select>
                  <p>目标原卡及导入卡均保留在审阅材料中。字段差异仍需审阅。</p>
                  {target && <pre className="max-h-32 overflow-auto">{activeItem.rightContent}</pre>}
                </label>
              )}
              {/* Diff view */}
              <div className="flex-1 p-2 overflow-hidden">
                <MergeDiffView
                  leftContent={activeItem.type==='style'?styleBody(activeItem.resolvedContent ?? activeItem.leftContent):activeItem.resolvedContent ?? activeItem.leftContent}
                  rightContent={activeItem.type==='style'?styleBody(activeItem.rightContent):activeItem.rightContent}
                  leftLabel={activeItem.resolution ? '合并结果' : '导入版本'}
                  rightLabel="现有版本"
                />
              </div>
              {/* Conflict operations */}
              <fieldset disabled={saving || cancelling} className="h-48 border-t border-vscode-panel-border shrink-0 relative">
                <MergeConflictItem
                  item={activeItem}
                  draft={draft}
                  note={note}
                  onDraftChange={changeDraft}
                  onResolve={handleResolve}
                  onReset={handleReset}
                  onAiMerge={handleAiMerge}
                  aiMerging={aiItems.includes(activeItemId)}
                />
              </fieldset>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 text-sm">
              {items.length === 0 ? '没有发现冲突' : '选择一个冲突项'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
