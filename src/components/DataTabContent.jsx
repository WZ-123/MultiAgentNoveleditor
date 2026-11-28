import { styleBody } from '../domain/styleEnvelope.mjs';
import { FactReviewDialog } from './FactReviewDialog.jsx';
import { committedSections } from './chatRunState.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { User, Globe, Book, Pen, Calendar, Loader2, Edit3, Save, X, Sparkles, Package, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { CharacterEnrichPanel } from './CharacterEnrichPanel.jsx';
import { CharacterCardDetails } from './CharacterCardDetails.jsx';
import { CharacterEditDialog } from './CharacterEditDialog.jsx';
import { createDraftId } from './manualDraftIdentity.mjs';
import { saveDataTabEdit, advanceDraftBaseline } from './dataTabSave.mjs';

async function masterOutlineFile(mana, dir) {
  const masterPath = `${dir}/outlines/outline.md`, legacyPath = `${dir}/outlines/main.md`;
  const legacy = !(await mana.fs.pathExists(masterPath)) && await mana.fs.pathExists(legacyPath);
  return { path: legacy ? legacyPath : masterPath, label: legacy ? '大纲' : '总大纲', level: 'master' };
}

/**
 * Scan outlines/ directory to build a hierarchy tree via mana.fs bridges.
 * @returns {{ volumes: Array, hasHierarchy: boolean }}
 */
async function buildOutlineTree(mana, novelDir) {
  const outlinesDir = `${novelDir}/outlines`;
  const tree = { volumes: [], hasHierarchy: false };
  try {
    const entries = await mana.fs.listDir(outlinesDir);
    for (const entry of entries || []) {
      const name = typeof entry === 'string' ? entry : (entry.name || '');
      const m = name.match(/^volume-(\d+)$/);
      if (!m) continue;
      tree.hasHierarchy = true;
      const volIdx = parseInt(m[1], 10);
      const volDir = `${outlinesDir}/volume-${String(volIdx).padStart(3, '0')}`;
      const vol = { index: volIdx, title: `第${volIdx}卷`, sections: [] };
      // Try to read volume outline.md for the title
      try {
        const volText = await mana.fs.readFile(`${volDir}/outline.md`, 'utf8');
        const h1 = volText.match(/^#\s+(.+)/m);
        if (h1) vol.title = h1[1].trim();
        if (vol.title.startsWith(`第${volIdx}卷`)) vol.title = h1[1].trim();
      } catch {}
      const secEntries = await mana.fs.listDir(volDir);
      for (const se of secEntries || []) {
        const sn = typeof se === 'string' ? se : (se.name || '');
        const sm = sn.match(/^section-(\d+)$/);
        if (!sm) continue;
        const secIdx = parseInt(sm[1], 10);
        const secDir = `${volDir}/section-${String(secIdx).padStart(3, '0')}`;
        const sec = { index: secIdx, title: `第${secIdx}节`, chapters: [] };
        try {
          const secText = await mana.fs.readFile(`${secDir}/outline.md`, 'utf8');
          const h1 = secText.match(/^#\s+(.+)/m);
          if (h1) sec.title = h1[1].trim();
        } catch {}
        const chEntries = await mana.fs.listDir(secDir);
        for (const ce of chEntries || []) {
          const cn = typeof ce === 'string' ? ce : (ce.name || '');
          const cm = cn.match(/^chapter-(\d+)\.md$/);
          if (!cm) continue;
          const chIdx = parseInt(cm[1], 10);
          const chPath = `${secDir}/chapter-${String(chIdx).padStart(3, '0')}.md`;
          const ch = { index: chIdx, title: `第${chIdx}章`, path: chPath };
          try {
            const chText = await mana.fs.readFile(chPath, 'utf8');
            const h1 = chText.match(/^#\s+(.+)/m);
            if (h1) ch.title = h1[1].trim();
          } catch {}
          sec.chapters.push(ch);
        }
        sec.chapters.sort((a, b) => a.index - b.index);
        vol.sections.push(sec);
      }
      vol.sections.sort((a, b) => a.index - b.index);
      tree.volumes.push(vol);
    }
    tree.volumes.sort((a, b) => a.index - b.index);
  } catch {}
  return tree;
}



const dataDrafts = new Map();
const draftListeners = new Map();
function notifyDraft(key) { for (const listener of draftListeners.get(key) || []) listener(); }
export function DataTabContent(props) {
  return <BoundDataTabContent key={JSON.stringify([props.novelId, props.dataType])} {...props} />;
}
function BoundDataTabContent({ dataType, novelId, focusTarget }) {
  const draftKey = JSON.stringify([novelId, dataType]);
  const draftRef = useRef(dataDrafts.get(draftKey) || null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const mana = typeof window !== 'undefined' ? window.mana : null;
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const dataContainerRef = useRef(null);
  const focusedId = focusTarget?.novelId === novelId && focusTarget?.dataType === dataType ? focusTarget.targetId : null;
  const [editing, setEditing] = useState(!!draftRef.current);
  useEffect(() => {
    if (focusTarget?.novelId === novelId && focusTarget?.dataType === dataType && focusTarget?.targetId) setEditing(false);
  }, [focusTarget, novelId, dataType]);
  useEffect(() => {
    if (loading || focusTarget?.novelId !== novelId || focusTarget?.dataType !== dataType) return;
    const card = [...(dataContainerRef.current?.querySelectorAll('[data-resource-id]') || [])]
      .find(el => el.dataset.resourceId === focusTarget.targetId);
    card?.scrollIntoView({ block: 'center' });
    card?.focus({ preventScroll: true });
  }, [loading, data, novelId, dataType, focusTarget, editing]);
  const [editText, setEditText] = useState(draftRef.current?.text || '');
  const [saving, setSaving] = useState(!!draftRef.current?.pending);
  const [saveFeedback, setSaveFeedback] = useState('');
  const [showEnrichPanel, setShowEnrichPanel] = useState(false);
  const [enrichSelectedIds, setEnrichSelectedIds] = useState([]);
  const [editingCharacter, setEditingCharacter] = useState(null);
  const [savingCharacter, setSavingCharacter] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [externalChange, setExternalChange] = useState(false);
  useEffect(() => {
    const sync = () => {
      const current = dataDrafts.get(draftKey);
      draftRef.current = current || null;
      setSaving(!!current?.pending);
      if (current) setEditText(current.text); // Saving does not change the user's chosen view.
      else { setEditing(false); setRefreshKey(key => key + 1); }
    };
    const listeners = draftListeners.get(draftKey) || new Set();
    listeners.add(sync); draftListeners.set(draftKey, listeners);
    return () => { listeners.delete(sync); if (!listeners.size) draftListeners.delete(draftKey); };
  }, [draftKey]);
  const [regenerating, setRegenerating] = useState(false);
  const [showStyleSampling, setShowStyleSampling] = useState(false);
  const [styleSamplingMode, setStyleSamplingMode] = useState('auto');
  const [styleChapterNames, setStyleChapterNames] = useState([]);
  const [styleSample, setStyleSample] = useState(null);
  const [styleChapterCatalog, setStyleChapterCatalog] = useState([]);
  const [styleSampleLoading, setStyleSampleLoading] = useState(false);
  const [styleSampleError, setStyleSampleError] = useState('');
  const [styleSampleIdentity, setStyleSampleIdentity] = useState('');
  const [styleProgress, setStyleProgress] = useState(null);
  const [styleNow, setStyleNow] = useState(Date.now());
  const styleSelectionKey = JSON.stringify(styleChapterNames);
  const styleSamplingIdentity = JSON.stringify([styleSamplingMode, styleSamplingMode === 'manual' ? styleChapterNames : []]);
  useEffect(() => {
    if (dataType !== 'style' || !showStyleSampling) return;
    if (!mana?.novel?.styleSamplePreview) {
      setStyleSampleError('应用接口已更新，请重启应用后采集文风');
      setStyleSampleLoading(false);
      return;
    }
    let cancelled = false;
    setStyleSampleLoading(true); setStyleSampleError('');
    const options = styleSamplingMode === 'manual' ? { chapterNames: styleChapterNames } : styleSamplingMode === 'full' ? { coverage:'full' } : {};
    mana.novel.styleSamplePreview(novelId, options).then(sample => {
      if (!cancelled) { setStyleSample(sample); setStyleChapterCatalog(sample.chapters || []); setStyleSampleIdentity(styleSamplingIdentity); }
    }).catch(error => {
      if (!cancelled) { setStyleSample(null); setStyleSampleError(error.message || String(error)); }
    }).finally(() => { if (!cancelled) setStyleSampleLoading(false); });
    return () => { cancelled = true; };
  }, [mana, novelId, dataType, showStyleSampling, styleSamplingMode, styleSelectionKey]);
  useEffect(() => {
    if (dataType !== 'style' || !regenerating) return;
    setStyleNow(Date.now());
    const timer = setInterval(() => setStyleNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [dataType, regenerating]);
  const [pendingFactReview, setPendingFactReview] = useState(null);
  const [regenerationReview, setRegenerationReview] = useState(null);
  const currentNovelRef = useRef(novelId);
  currentNovelRef.current = novelId;
  useEffect(() => { setRegenerationReview(null); setRegenerating(false); setShowEnrichPanel(false); }, [novelId]);
  useEffect(() => {
    let cancelled = false;
    setPendingFactReview(null);
    if (['characters', 'style'].includes(dataType) && !showEnrichPanel && novelId && mana?.novel?.listReview) {
      mana.novel.listReview(novelId).then((reviews) => {
        if (cancelled) return;
        const first = reviews.find(r => dataType === 'style' ? r.kind === 'style-regeneration' : r.kind !== 'style-regeneration');
        if (!first) return;
        if (first.kind === 'regeneration' && !first.fields.length) setRegenerationReview({ ...first, reviewId: first.id, novelId, characters: first.candidates.length, removed: first.plan.changes.filter((c) => c.after === null).length });
        else setPendingFactReview(first.id);
      }).catch((e) => { if (!cancelled) setSaveFeedback(e.message); });
    }
    return () => { cancelled = true; };
  }, [novelId, dataType, refreshKey, showEnrichPanel]);
  useEffect(() => {
    if (dataType !== 'style' || !novelId || !mana?.novel?.styleRegenerationState) return;
    let cancelled = false, receivedEvent = false;
    const apply = state => {
      if (cancelled) return;
      setRegenerating(state.state === 'running');
      setStyleProgress(state.state === 'running' ? state : null);
      if (state.state === 'running') setShowStyleSampling(false);
      if (state.state === 'review') setPendingFactReview(state.reviewId);
      if (state.state === 'failed') setSaveFeedback(`文风总结失败：${state.error}`);
    };
    const off = mana.novel.onStyleRegeneration?.(state => {
      if (state.novelId !== novelId) return;
      receivedEvent = true; apply(state);
    });
    mana.novel.styleRegenerationState(novelId).then(state => {
      if (!receivedEvent) apply(state);
    }).catch(error => { if (!cancelled && !receivedEvent) setSaveFeedback(error.message); });
    return () => { cancelled = true; off?.(); };
  }, [mana, novelId, dataType]);

  // Hierarchical outline state
  const [outlineHierarchy, setOutlineHierarchy] = useState(null);
  const [outlineCurrentFile, setOutlineCurrentFile] = useState(null);

  // Load data whenever dataType or novelId changes.
  // Guard against stale async results with a cancelled flag so a
  // late response from the previous dataType never overwrites state.
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    setLoading(true);

    const doLoad = async () => {
      if (!mana?.novel || !novelId) {
        if (!cancelled) setLoading(false);
        return;
      }
      try {
        const nid = novelId;
        let result = null;
        if (dataType === 'characters') {
          const chars = await mana.novel.listCharacters(nid);
          result = Array.isArray(chars) ? chars : [];
        } else if (dataType === 'assets') {
          const assets = await mana.novel.listAssets(nid);
          result = Array.isArray(assets) ? assets : [];
        } else if (dataType === 'world') {
          const w = await mana.novel.readWorld(nid);
          result = w || { lore: '', places: [] };
        } else if (dataType === 'timeline') {
          const evts = await mana.novel.listTimeline(nid);
          result = Array.isArray(evts) ? evts : [];
        } else if (dataType === 'outline') {
          const active = (await mana.novel.list()).find(entry => entry.id === nid);
          if (!active?.dir) { if (!cancelled) { setLoading(false); } return; }
          const dir = active.dir;
          // Scan for hierarchical structure
          const tree = await buildOutlineTree(mana, dir);
          if (cancelled) return;
          setOutlineHierarchy(tree);
          // A legacy-only project keeps its existing file. New projects use
          // the same canonical destination as the store and MCP.
          const currentFile = await masterOutlineFile(mana, dir);
          setOutlineCurrentFile(currentFile);
          result = await mana.fs.pathExists(currentFile.path) ? await mana.fs.readFile(currentFile.path, 'utf8') : '';
        } else if (dataType === 'style') {
          let text = '';
          text = await mana.novel.readStyleMemory(nid);
          result = text || '';
        }
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(err?.message || String(err));
      }
      if (!cancelled) setLoading(false);
    };

    doLoad();
    return () => { cancelled = true; };
  }, [mana, novelId, dataType, refreshKey]);

  useEffect(() => {
    if (!novelId || !mana?.codex?.onEvent) return undefined;
    return mana.codex.onEvent(payload => {
      if (payload.novelId !== novelId || !committedSections(payload.committedResources).includes(dataType)) return;
      if (editing || editingCharacter) {
        setExternalChange(true);
        setSaveFeedback('资料已被其他任务更新，本地草稿已保留；保存时将核对原始版本，冲突不会覆盖。');
      } else setRefreshKey(key => key + 1);
    });
  }, [dataType, mana, novelId, editing, editingCharacter]);
  useEffect(() => {
    if (externalChange && !editing && !editingCharacter) {
      setExternalChange(false); setRefreshKey(key => key + 1);
    }
  }, [externalChange, editing, editingCharacter]);

  const startEdit = () => {
    const retained = dataDrafts.get(draftKey);
    if (retained) { draftRef.current = retained; setEditText(retained.text); setEditing(true); return; }
    const text = dataType === 'characters' ? JSON.stringify(data, null, 2)
      : dataType === 'assets' ? JSON.stringify(data, null, 2)
      : dataType === 'world' ? JSON.stringify(data, null, 2)
      : dataType === 'timeline' ? JSON.stringify(data, null, 2)
      : (typeof data === 'string' ? dataType==='style'?styleBody(data):data : JSON.stringify(data || '', null, 2));
    const draft = { id: createDraftId(), novelId, dataType, resourcePath: outlineCurrentFile?.path,
      baseline: structuredClone(data), revision: 0, text };
    draftRef.current = draft; dataDrafts.set(draftKey, draft);
    setEditText(text);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!mana?.novel || !novelId) return;
    if (draftRef.current?.pending) return;
    const submitted = { ...draftRef.current };
    draftRef.current.pending = true; notifyDraft(draftKey);
    setSaving(true);
    setError('');
    setSaveFeedback('');
    try {
      const result = await saveDataTabEdit({
        mana,
        novelId,
        dataType,
        editText,
        outlineCurrentFile,
        draft: submitted,
      });
      const current = dataDrafts.get(draftKey);
      if (current?.id === submitted.id && current.revision === submitted.revision) {
        dataDrafts.delete(draftKey); draftRef.current = null;
        if (mounted.current) setEditing(false);
      } else if (current?.id === submitted.id) {
        current.baseline = advanceDraftBaseline(submitted, result.receipt.snapshot);
      }
      if (mounted.current) { setSaveFeedback(result?.message || '保存成功'); setRefreshKey((key) => key + 1); }
    } catch (err) {
      if (mounted.current) setSaveFeedback(`保存失败：${err?.message || String(err)}（草稿已保留）`);
    }
    const remaining = dataDrafts.get(draftKey);
    if (remaining?.id === submitted.id) remaining.pending = false;
    notifyDraft(draftKey);
    if (mounted.current) setSaving(false);
  };

  if (!novelId) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500 text-sm">
        未打开小说项目，无法加载数据
      </div>
    );
  }

  if (loading && !editing) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500 text-sm">
        <Loader2 size={16} className="animate-spin mr-2" /> 加载中…
      </div>
    );
  }

  if (error && !editing && !editingCharacter) {
    return <div className="flex items-center justify-center h-full text-rose-400 text-sm">{error}</div>;
  }

  if (editing) {
    return (
      <div className="h-full flex flex-col bg-vscode-bg" data-testid="data-tab-editor" data-project-id={novelId} data-resource-type={dataType}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-vscode-panel-border bg-vscode-sidebar">
          <span className="text-xs text-gray-400 font-mono">编辑 JSON / Markdown（切换后草稿保留；集合项需唯一 id）</span>
          <div className="flex shrink-0 gap-1 items-center">
            <button onClick={() => { dataDrafts.delete(draftKey); draftRef.current = null; setEditing(false); setRefreshKey(key => key + 1); }} className="flex items-center gap-1 whitespace-nowrap px-2 py-0.5 text-gray-400 hover:text-gray-200 text-xs"><X size={12}/>取消</button>
            <button data-testid="data-tab-save" onClick={saveEdit} disabled={saving} className="whitespace-nowrap px-3 py-0.5 bg-blue-700 text-white rounded hover:bg-blue-600 text-xs disabled:opacity-40 flex items-center gap-1"><Save size={12}/>{saving?'保存中':'保存'}</button>
          </div>
          {saveFeedback && <div className={`w-full text-xs ${externalChange ? 'text-amber-300' : saveFeedback.includes('失败') ? 'text-rose-400' : 'text-green-400'}`}>{saveFeedback}</div>}
        </div>
        <textarea data-testid="data-tab-editor-textarea" className="flex-1 w-full bg-transparent text-gray-300 font-mono text-xs p-4 resize-none outline-none border-none" value={editText} onChange={(e) => {
          const next = { ...draftRef.current, text: e.target.value, revision: (draftRef.current?.revision || 0) + 1 };
          draftRef.current = next; dataDrafts.set(draftKey, next); setEditText(next.text);
        }} />
      </div>
    );
  }

  const s = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v || ''));

  const handleStyleRegenerate = async () => {
    if (regenerating || pendingFactReview || styleSampleLoading || styleSampleError || styleSampleIdentity !== styleSamplingIdentity || !styleSample?.sampledCharacters || !mana?.novel?.regenerateStyle) return;
    if (styleSamplingMode === 'manual' && !styleChapterNames.length) return;
    setRegenerating(true); setSaveFeedback(''); setShowStyleSampling(false);
    setStyleProgress({ phase: 'sampling', startedAt: Date.now(), toolCalls: 0 });
    try {
      const result = await mana.novel.regenerateStyle(novelId, styleSamplingMode === 'manual' ? { chapterNames: styleChapterNames } : styleSamplingMode === 'full' ? { coverage:'full' } : {});
      if (mounted.current) setPendingFactReview(result.reviewId);
    } catch (error) {
      if (mounted.current) setSaveFeedback(`文风总结失败：${error.message || String(error)}`);
    } finally {
      const state = await mana.novel.styleRegenerationState?.(novelId).catch(() => null);
      if (mounted.current) {
        setRegenerating(state?.state === 'running');
        if (state?.state === 'running') setStyleProgress(state);
      }
    }
  };

  const handleRegenerate = async () => {
    if (!mana?.novel || !novelId) return;
    // Double confirmation 1
    if (!window.confirm('是否扫描小说并准备新的角色卡候选？提取完成后需审阅确认才会替换现有角色卡。')) {
      return;
    }
    const targetNovelId = novelId;
    setRegenerating(true);
    setSaveFeedback('');
    try {
      const check = await mana.novel.regenerateCharacters(novelId, false);
      if (check?.needConfirm) {
        let proceed = true;
        if (check.isLong) {
          // Extra confirmation for long novels
          proceed = window.confirm(`该小说共约 ${check.wordCountWan} 万字，重新生成角色卡将消耗较多时间与 API 费用。是否继续？`);
        }
        if (proceed) {
          const prepared = await mana.novel.regenerateCharacters(novelId, true);
          if (currentNovelRef.current === targetNovelId) {
            if (prepared.fields?.length) setPendingFactReview(prepared.reviewId);
            else setRegenerationReview({ ...prepared, novelId: targetNovelId });
          }
        }
      }
    } catch (err) {
      if (currentNovelRef.current === targetNovelId) setSaveFeedback(`重新生成失败: ${err?.message || String(err)}`);
    }
    if (currentNovelRef.current === targetNovelId) setRegenerating(false);
  };

  const finishRegenerationReview = async (approved) => {
    const review = regenerationReview;
    if (!review || review.novelId !== novelId) return;
    setRegenerating(true);
    try {
      const result = await mana.novel.regenerateCharacters(review.novelId, true, { reviewId: review.reviewId, approved });
      if (currentNovelRef.current !== review.novelId) return;
      setRegenerationReview(null);
      setSaveFeedback(result.cancelled ? '已保留现有角色卡' : `已重新生成 ${result.characters} 个角色`);
      if (!result.cancelled) setRefreshKey((key) => key + 1);
    } catch (error) {
      if (currentNovelRef.current === review.novelId) setSaveFeedback(`角色替换失败: ${error.message || String(error)}`);
    } finally {
      if (currentNovelRef.current === review.novelId) setRegenerating(false);
    }
  };

  const saveCharacter = async (character, baseline = editingCharacter, identity) => {
    if (!mana?.novel?.commitManualDraft || !novelId || !identity?.id) throw new Error('缺少草稿身份或保存接口');
    setSavingCharacter(true);
    setError('');
    try {
      const receipt = await mana.novel.commitManualDraft(novelId, {
        novelId, dataType: 'characters', baseline: [baseline], value: [character],
        draftId: identity.id, revision: identity.revision,
      });
      if (!receipt?.committed || receipt.draftId !== identity.id || receipt.revision !== identity.revision) throw new Error('角色保存回执与草稿不匹配');
      setSaveFeedback(`已保存角色「${character.name || character.id}」`);
      setEditingCharacter(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setSaveFeedback(`保存失败：${err?.message || String(err)}`);
      throw err;
    } finally {
      setSavingCharacter(false);
    }
  };

  const deleteCharacter = async (character) => {
    if (!mana?.novel?.deleteCharacter || !novelId || !character?.id) return;
    const confirmed = window.confirm(`确定删除角色「${character.name || character.id}」吗？\n\n这会删除该角色卡，不会修改小说正文。`);
    if (!confirmed) return;
    setSavingCharacter(true);
    setError('');
    try {
      const deleted = await mana.novel.deleteCharacter(novelId, character.id);
      if (!deleted) throw new Error(`角色不存在或已被删除: ${character.id}`);
      setSaveFeedback(`已删除角色「${character.name || character.id}」`);
      setEditingCharacter(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setSavingCharacter(false);
    }
  };

  const createAsset = async () => {
    if (!mana?.novel || !novelId) return;
    const raw = await window.mana?.prompt?.show?.('输入资产 ID / 名称', 'key-item');
    const id = String(raw || '').trim();
    if (!id) return;
    const name = await window.mana?.prompt?.show?.('输入资产显示名称', id);
    try {
      await mana.novel.upsertAsset(novelId, {
        id,
        name: String(name || id).trim() || id,
        type: '道具',
        status: 'active',
        grantedTo: [],
      });
      setSaveFeedback('资产已创建');
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const grantAssetToCharacter = async (asset) => {
    if (!asset?.id || !mana?.novel || !novelId) return;
    const charId = await window.mana?.prompt?.show?.(`把「${asset.name || asset.id}」授予角色 ID`, '');
    if (!String(charId || '').trim()) return;
    try {
      await mana.novel.grantAsset(novelId, {
        assetId: asset.id,
        charId: String(charId).trim(),
        chapterRef: '',
        note: '手动授权',
        baseGrantedTo: Array.isArray(asset.grantedTo) ? asset.grantedTo : [],
      });
      setSaveFeedback('资产授权已保存');
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const revokeAssetFromCharacter = async (asset) => {
    if (!asset?.id || !mana?.novel || !novelId) return;
    const activeHolders = (Array.isArray(asset.grantedTo) ? asset.grantedTo : [])
      .filter((entry) => entry && entry.revoked !== true && entry.charId)
      .map((entry) => entry.charId);
    const charId = await window.mana?.prompt?.show?.(`回收「${asset.name || asset.id}」的角色 ID`, activeHolders[0] || '');
    if (!String(charId || '').trim()) return;
    try {
      await mana.novel.revokeAsset(novelId, {
        assetId: asset.id,
        charId: String(charId).trim(),
        chapterRef: '',
        note: '手动回收',
        baseGrantedTo: Array.isArray(asset.grantedTo) ? asset.grantedTo : [],
      });
      setSaveFeedback('资产回收已保存');
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const auditAssetList = async () => {
    if (!mana?.novel || !novelId) return;
    try {
      const result = await mana.novel.auditAssets(novelId);
      setSaveFeedback(result?.issueCount ? `发现 ${result.issueCount} 个资产问题` : '资产审计通过');
      setData((current) => {
        const next = Array.isArray(current) ? [...current] : [];
        next._audit = result;
        return next;
      });
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  if (dataType === 'characters') {
    return (
      <div ref={dataContainerRef} className="character-view h-full min-w-0 overflow-y-auto p-4 text-sm relative">
        {draftRef.current && <div role="status" className="sticky top-0 z-10 mb-3 rounded border border-amber-700/50 bg-vscode-editor-bg p-2 text-xs text-amber-300">高级编辑草稿已保留。<button data-testid="resume-data-draft" className="ml-2 underline" onClick={startEdit}>返回草稿</button>{saveFeedback && <p className="mt-1" data-testid="retained-draft-feedback">{saveFeedback}</p>}</div>}
        {focusedId && Array.isArray(data) && !data.some(ch => ch.id === focusedId) && <p role="alert" className="text-amber-300 mb-3">搜索命中的角色已不存在，请重新搜索。</p>}
        {pendingFactReview && <FactReviewDialog api={mana.novel} ownerId={novelId} reviewId={pendingFactReview} onComplete={() => { setPendingFactReview(null); setRefreshKey((k) => k + 1); }} />}
        {regenerationReview?.novelId === novelId && (
          <div className="fixed inset-0 z-[110] bg-black/70 flex items-center justify-center p-8" role="dialog" aria-label="审阅重新生成的角色卡" data-testid="regeneration-review">
            <div className="bg-vscode-panel-bg border border-vscode-panel-border rounded-lg w-[760px] max-w-full max-h-full flex flex-col p-4 gap-3">
              <h2 className="text-gray-200 font-semibold">审阅角色卡候选</h2>
              <p className="text-xs text-gray-400">候选 {regenerationReview.characters} 个，将删除旧卡 {regenerationReview.removed} 个。确认替换后保留原角色的记忆文件；审阅期间的修改会触发版本检查。</p>
              <textarea className="w-full h-[50vh] min-h-32 bg-vscode-bg text-gray-300 text-xs font-mono p-3 resize-y" aria-label="候选角色卡完整内容" readOnly value={JSON.stringify(regenerationReview.candidates, null, 2)} />
              <div className="flex justify-end gap-3">
                <button disabled={regenerating} className="text-gray-300 text-xs" onClick={() => finishRegenerationReview(false)}>保留现有角色卡</button>
                <button disabled={regenerating} className="rounded bg-blue-700 text-white px-3 py-2 text-xs" onClick={() => finishRegenerationReview(true)}>确认替换角色卡</button>
              </div>
            </div>
          </div>
        )}
        <div className="character-view-toolbar mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-lg font-bold text-gray-200 flex flex-wrap items-center gap-2">
            <User size={18}/>角色卡 ({data.length || 0})
            {saveFeedback && !draftRef.current && (
              <span className={`text-[11px] ml-2 ${saveFeedback.includes('失败') || saveFeedback.includes('错误') ? 'text-rose-400' : 'text-green-400'}`}>
                {saveFeedback}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {Array.isArray(data) && data.length > 0 && (
              <button
                onClick={() => { setEnrichSelectedIds((data || []).filter((c) => c.isOriginal === false).map((c) => c.id)); setShowEnrichPanel(true); }}
                className="px-2 py-0.5 bg-amber-900/40 text-amber-400 hover:text-amber-300 border border-amber-700/40 rounded text-xs flex items-center gap-1"
                title="联网搜索已标记为二创的角色"
              >
                <Sparkles size={11}/>联网补全人设
              </button>
            )}
            <button
              onClick={handleRegenerate}
              disabled={regenerating || !!regenerationReview}
              className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1 disabled:opacity-40"
              title="提取候选角色卡，审阅确认后替换"
            >
              {regenerating ? <Loader2 size={11} className="animate-spin"/> : <Pen size={11}/>}
              {regenerating ? '生成中...' : '重新生成'}
            </button>
            <button
              data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType}
              onClick={startEdit}
              className="px-2 py-0.5 bg-vscode-active-item text-gray-500 hover:text-gray-300 rounded text-xs flex items-center gap-1"
              title="高级用法：直接编辑全部角色的 JSON。普通修改请使用角色卡上的编辑按钮。"
            ><Edit3 size={11}/>高级 JSON</button>
          </div>
        </div>
        {!data || !Array.isArray(data) || data.length === 0 ? (
          <div className="text-gray-500 italic">暂无角色数据 — 导入小说并运行AI分析后自动生成</div>
        ) : (
          <div className="character-view-grid grid items-start gap-4">
            {data.map((ch, i) => (
              <div key={ch.id || i} data-resource-id={ch.id} tabIndex={-1} className={`character-card min-w-0 border rounded p-4 outline-none ${focusedId === ch.id ? 'border-blue-400 ring-1 ring-blue-400' : 'border-vscode-panel-border'}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="character-card-text min-w-0 flex-1 font-semibold text-gray-200 text-base">{s(ch.name || ch.id || '?')}</div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {ch.isOriginal === true && (
                      <span className="text-[10px] bg-green-900/40 text-green-400 px-1 rounded">原创</span>
                    )}
                    {ch.isOriginal !== true && ch.sourceWork && (
                      <span className="text-[10px] bg-blue-900/40 text-blue-400 px-1 rounded" title={`出自《${ch.sourceWork}》`}>同人</span>
                    )}
                    {ch.isOriginal === undefined && (
                      <span className="text-[10px] bg-amber-900/40 text-amber-400 px-1 rounded">归属未确认</span>
                    )}
                    <button
                      onClick={() => { setEnrichSelectedIds([ch.id]); setShowEnrichPanel(true); }}
                      className="text-amber-500/60 hover:text-amber-400"
                      title={ch.isOriginal === true ? '当前标记为原创，请先编辑角色归属' : ch.isOriginal === false ? '联网补全该角色' : '请先编辑并确认角色归属'}
                      disabled={ch.isOriginal !== false}
                    >
                      <Sparkles size={12} />
                    </button>
                    <button
                      onClick={() => setEditingCharacter(ch)}
                      className="text-blue-400/60 hover:text-blue-300"
                      title="编辑角色卡"
                      aria-label={`编辑角色卡 ${s(ch.name || ch.id)}`}
                    >
                      <Edit3 size={12} />
                    </button>
                    <button
                      onClick={() => deleteCharacter(ch)}
                      className="text-rose-500/60 hover:text-rose-400"
                      title="删除角色"
                      aria-label={`删除角色 ${s(ch.name || ch.id)}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <CharacterCardDetails character={ch} />
              </div>
            ))}
          </div>
        )}
        {showEnrichPanel && (
          <CharacterEnrichPanel
            novelId={novelId}
            characters={data || []}
            initialSelectedIds={enrichSelectedIds}
            onClose={() => { setShowEnrichPanel(false); setRefreshKey((k) => k + 1); }}
            onComplete={() => { setRefreshKey((k) => k + 1); }}
          />
        )}
        {externalChange && <div role="alert" className="p-2 text-xs text-amber-300">{saveFeedback}</div>}
        {editingCharacter && (
          <CharacterEditDialog
            key={editingCharacter.id}
            draftIdentity={JSON.stringify([novelId, editingCharacter.id])}
            character={editingCharacter}
            saving={savingCharacter}
            onCancel={() => setEditingCharacter(null)}
            onSave={saveCharacter}
            onDelete={deleteCharacter}
          />
        )}
      </div>
    );
  }

  if (dataType === 'assets') {
    const audit = data?._audit || null;
    const assets = Array.isArray(data) ? data : [];
    const activeHolders = (asset) => (Array.isArray(asset.grantedTo) ? asset.grantedTo : [])
      .filter((entry) => entry && entry.revoked !== true && entry.charId)
      .map((entry) => entry.charId);

    return (
      <div className="h-full overflow-y-auto p-4 text-sm">
        <div className="flex items-center justify-between mb-3">
          <div className="text-lg font-bold text-gray-200 flex items-center gap-2">
            <Package size={18}/>资产/物品 ({assets.length || 0})
            {saveFeedback && (
              <span className={`text-[11px] ml-2 ${saveFeedback.includes('发现') || saveFeedback.includes('失败') || saveFeedback.includes('错误') ? 'text-amber-400' : 'text-green-400'}`}>
                {saveFeedback}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={createAsset} className="px-2 py-0.5 bg-blue-700 text-white hover:bg-blue-600 rounded text-xs flex items-center gap-1"><Plus size={11}/>新建资产</button>
            <button onClick={auditAssetList} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><ShieldAlert size={11}/>审计资产</button>
            <button data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType} onClick={startEdit} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><Edit3 size={11}/>编辑 JSON</button>
          </div>
        </div>
        {audit?.issues?.length > 0 && (
          <div className="mb-3 rounded border border-amber-700/50 bg-amber-950/20 p-3 text-xs">
            <div className="mb-1 font-semibold text-amber-300">资产审计问题</div>
            <div className="space-y-1">
              {audit.issues.map((issue, index) => (
                <div key={`${issue.code}-${index}`} className="text-amber-100/90">
                  [{issue.severity}] {issue.assetName || issue.assetId}: {issue.message}
                </div>
              ))}
            </div>
          </div>
        )}
        {!assets.length ? (
          <div className="text-gray-500 italic">暂无资产数据 — 可以新建资产，或让 AI/MCP 记录关键道具流转</div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {assets.map((asset, index) => {
              const holders = activeHolders(asset);
              return (
                <div key={asset.id || index} className="border border-vscode-panel-border rounded p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-gray-200 text-base">{s(asset.name || asset.id || '?')}</div>
                      <div className="text-[10px] text-gray-600">{s(asset.id)}</div>
                    </div>
                    <div className="flex gap-1">
                      <button onClick={() => grantAssetToCharacter(asset)} className="px-2 py-0.5 rounded bg-green-900/40 text-green-300 hover:text-green-200 text-[10px]">授权</button>
                      <button onClick={() => revokeAssetFromCharacter(asset)} className="px-2 py-0.5 rounded bg-rose-900/40 text-rose-300 hover:text-rose-200 text-[10px]">回收</button>
                    </div>
                  </div>
                  <div className="mt-2 space-y-1 text-xs text-gray-500">
                    {asset.type && <div>类型: {s(asset.type)}</div>}
                    {asset.status && <div>状态: {s(asset.status)}</div>}
                    {asset.location && <div>地点: {s(asset.location)}</div>}
                    {asset.ownerId && <div>所有者: {s(asset.ownerId)}</div>}
                    {asset.description && <div className="text-gray-400 whitespace-pre-wrap">描述: {s(asset.description)}</div>}
                    {holders.length > 0 ? (
                      <div className="text-green-300/80">当前持有人: {holders.join('、')}</div>
                    ) : (
                      <div className="text-gray-600">当前无活跃持有人</div>
                    )}
                    {Array.isArray(asset.grantedTo) && asset.grantedTo.length > 0 && (
                      <div className="mt-2 border-t border-vscode-panel-border/50 pt-2">
                        <div className="text-gray-400 mb-1">流转记录</div>
                        {asset.grantedTo.slice(-4).reverse().map((entry, idx) => (
                          <div key={idx} className="text-[10px] text-gray-500">
                            {entry.revoked ? '回收' : '授权'} {s(entry.charId)} {entry.chapterRef ? `@ ${s(entry.chapterRef)}` : ''} {entry.note ? `- ${s(entry.note)}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (dataType === 'world') {
    return (
      <div className="h-full overflow-y-auto p-4 text-sm">
        <div className="flex items-center justify-between mb-3">
          <div className="text-lg font-bold text-gray-200 flex items-center gap-2"><Globe size={18}/>世界观</div>
          <button data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType} onClick={startEdit} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><Edit3 size={11}/>编辑</button>
        </div>
        {data?.lore ? (
          <div className="whitespace-pre-wrap text-gray-300 leading-relaxed">{s(data.lore)}</div>
        ) : (
          <div className="text-gray-500">暂无世界观数据</div>
        )}
        {data?.places?.length > 0 && (
          <div className="mt-4">
            <div className="font-semibold text-gray-300 mb-1">地点</div>
            {data.places.map((p, i) => (
              <div key={i} className="border border-vscode-panel-border rounded p-2 mb-1">
                <span className="text-gray-200">{p.name}</span>
                {p.type && <span className="text-gray-500 ml-1">({p.type})</span>}
                {p.description && <div className="text-gray-400 text-xs mt-0.5">{p.description}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (dataType === 'timeline') {
    return (
      <div className="h-full overflow-y-auto p-4 text-sm">
        <div className="flex items-center justify-between mb-3">
          <div className="text-lg font-bold text-gray-200 flex items-center gap-2"><Calendar size={18}/>时间线 ({data.length || 0})</div>
          <button data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType} onClick={startEdit} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><Edit3 size={11}/>编辑</button>
        </div>
        {!data || !Array.isArray(data) || data.length === 0 ? (
          <div className="text-gray-500 italic">暂无时间线事件</div>
        ) : (
          <div className="space-y-2">
            {data.map((ev, i) => (
              <div key={ev.id || i} className="border-l-2 border-vscode-panel-border pl-3 py-1">
                <div className="text-gray-400 text-xs">{s(Object.hasOwn(ev, 'when') ? ev.when : (ev.timestamp ?? ev.title ?? `事件 ${i+1}`))}</div>
                <div className="text-gray-300 text-sm mt-0.5">{s(Object.hasOwn(ev, 'description') ? ev.description : (ev.event ?? ev.title ?? ''))}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (dataType === 'outline') {
    const text = typeof data === 'string' ? data : JSON.stringify(data ?? '', null, 2);
    const tree = outlineHierarchy;
    const hasTree = tree?.hasHierarchy && tree.volumes.length > 0;

    const handleNav = async (fileInfo) => {
      setOutlineCurrentFile(fileInfo);
      try {
        const content = await mana.fs.readFile(fileInfo.path, 'utf8');
        setData(content);
      } catch { setData('(空)'); }
    };

    return (
      <div className="h-full flex flex-col text-sm">
        {/* Header */}
        <div className="flex items-center justify-between px-3 py-1 border-b border-vscode-panel-border shrink-0">
          <div className="text-sm font-bold text-gray-200 flex items-center gap-2">
            <Book size={16}/>大纲
            <span className="text-[10px] text-gray-500 font-normal ml-1">
              {outlineCurrentFile?.label || ''}
            </span>
          </div>
          <button data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType} onClick={startEdit} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><Edit3 size={11}/>编辑</button>
        </div>
        <div className="flex flex-1 overflow-hidden">
          {/* Tree sidebar */}
          {hasTree && (
            <div className="w-48 shrink-0 overflow-y-auto border-r border-vscode-panel-border bg-vscode-sidebar/30 p-2 text-xs text-gray-400 space-y-0.5">
              {/* Master outline */}
              <div
                className={`cursor-pointer px-2 py-1 rounded hover:bg-vscode-active-item/60 ${!outlineCurrentFile?.path?.includes('volume-') ? 'bg-vscode-active-item text-gray-200' : ''}`}
                onClick={async () => {
                  const active = await mana.novel.active();
                  if (!active?.dir) return;
                  handleNav(await masterOutlineFile(mana, active.dir));
                }}
              ><span className="text-gray-500 mr-1">[#]</span> 总大纲</div>
              {/* Volumes */}
              {tree.volumes.map(v => (
                <div key={v.index}>
                  <div
                    className={`cursor-pointer px-2 py-1 rounded hover:bg-vscode-active-item/60 ${outlineCurrentFile?.path?.includes(`volume-${String(v.index).padStart(3, '0')}`) && !outlineCurrentFile?.path?.includes('section-') ? 'bg-vscode-active-item text-gray-200' : ''}`}
                    onClick={async () => {
                      const active = await mana.novel.active();
                      if (!active?.dir) return;
                      handleNav({ path: `${active.dir}/outlines/volume-${String(v.index).padStart(3, '0')}/outline.md`, label: v.title, level: 'volume', volumeIndex: v.index });
                    }}
                  ><span className="text-gray-500 mr-1">[V]</span> {v.title}</div>
                  {v.sections.map(s => (
                    <div key={s.index} className="ml-3">
                      <div
                        className={`cursor-pointer px-2 py-0.5 rounded hover:bg-vscode-active-item/60 ${outlineCurrentFile?.path?.includes(`section-${String(s.index).padStart(3, '0')}`) && !outlineCurrentFile?.path?.endsWith('.md') ? 'bg-vscode-active-item text-gray-200' : ''}`}
                        onClick={async () => {
                          const active = await mana.novel.active();
                          if (!active?.dir) return;
                          handleNav({ path: `${active.dir}/outlines/volume-${String(v.index).padStart(3, '0')}/section-${String(s.index).padStart(3, '0')}/outline.md`, label: s.title, level: 'section', volumeIndex: v.index, sectionIndex: s.index });
                        }}
                      ><span className="text-gray-500 mr-1">[S]</span> {s.title}</div>
                      {s.chapters.map(c => (
                        <div key={c.index} className="ml-3">
                          <div
                            className={`cursor-pointer px-2 py-0.5 rounded hover:bg-vscode-active-item/60 ${outlineCurrentFile?.path === c.path ? 'bg-vscode-active-item text-gray-200' : ''}`}
                            onClick={() => handleNav({ path: c.path, label: c.title, level: 'chapter', volumeIndex: v.index, sectionIndex: s.index, chapterIndex: c.index })}
                          ><span className="text-gray-500 mr-1">[C]</span> {c.title}</div>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
          {/* Content area */}
          <div className="flex-1 overflow-y-auto p-4">
            {!text || text === '(空)' || text === '(无大纲)' ? (
              <div className="text-gray-500 italic">
                {hasTree ? '从左侧选择一个大纲文件查看' : '暂无大纲数据'}
              </div>
            ) : (
              <div className="text-gray-300 whitespace-pre-wrap leading-relaxed">{text}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (dataType === 'style') {
    const text = typeof data === 'string' ? styleBody(data) : JSON.stringify(data ?? '', null, 2);
    const phaseText = { sampling: '采集样本', extraction: '并行提取', verification: '核对来源与汇总', publishing: '准备审阅' }[styleProgress?.phase] || '准备总结';
    const elapsed = Math.max(0, Math.floor((styleNow - (styleProgress?.startedAt || styleNow)) / 1000));
    const tasksTotal = styleProgress?.tasksTotal ?? styleProgress?.taskCount;
    const tasksCompleted = styleProgress?.tasksCompleted ?? styleProgress?.completedTasks ?? 0;
    return (
      <div className="h-full overflow-y-auto p-4 text-sm" data-testid="style-page">
        {pendingFactReview && <FactReviewDialog api={mana.novel} ownerId={novelId} reviewId={pendingFactReview} onComplete={() => { setPendingFactReview(null); setRefreshKey(k => k + 1); }} />}
        <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
          <div className="text-lg font-bold text-gray-200 flex items-center gap-2"><Pen size={18}/>文风</div>
          <button data-testid="style-regenerate" disabled={regenerating || !!pendingFactReview} onClick={() => setShowStyleSampling(value => !value)} className="px-2 py-1 rounded text-xs text-gray-300 bg-vscode-active-item disabled:opacity-40">{regenerating ? `${phaseText}…` : '重新总结文风'}</button>
          <button data-testid="data-tab-edit" data-project-id={novelId} data-resource-type={dataType} onClick={startEdit} className="px-2 py-0.5 bg-vscode-active-item text-gray-400 hover:text-gray-200 rounded text-xs flex items-center gap-1"><Edit3 size={11}/>编辑</button>
        </div>
        {showStyleSampling && !regenerating && !pendingFactReview && <div data-testid="style-sampling" className="border border-vscode-panel-border rounded p-3 mb-4 space-y-3">
          <div className="flex flex-wrap gap-4 text-gray-300">
            <label className="flex items-center gap-2"><input type="radio" name={`style-sampling-${novelId}`} data-testid="style-sampling-auto" checked={styleSamplingMode === 'auto'} onChange={() => setStyleSamplingMode('auto')} />自动分散采集</label>
            <label className="flex items-center gap-2"><input type="radio" name={`style-sampling-${novelId}`} data-testid="style-sampling-full" checked={styleSamplingMode === 'full'} onChange={() => setStyleSamplingMode('full')} />全量采集</label>
            <label className="flex items-center gap-2"><input type="radio" name={`style-sampling-${novelId}`} data-testid="style-sampling-manual" checked={styleSamplingMode === 'manual'} disabled={!styleChapterCatalog.length} onChange={() => { setStyleChapterNames(styleChapterCatalog.map(chapter => chapter.name)); setStyleSamplingMode('manual'); }} />手动选章</label>
          </div>
          {styleSamplingMode === 'manual' && <div className="max-h-52 overflow-y-auto space-y-1" data-testid="style-chapter-selection">
            {styleChapterCatalog.map(chapter => <label key={chapter.name} className="flex items-start gap-2 text-gray-300 break-all"><input type="checkbox" className="mt-1" data-style-chapter={chapter.name} checked={styleChapterNames.includes(chapter.name)} onChange={event => setStyleChapterNames(names => event.target.checked ? [...names, chapter.name] : names.filter(name => name !== chapter.name))} /><span>{chapter.title || chapter.name} <span className="text-gray-500">{Number(chapter.characters || 0).toLocaleString()} 字</span></span></label>)}
          </div>}
          {styleSampleLoading ? <p className="text-xs text-gray-400">计算采集范围…</p> : styleSampleError ? <p role="alert" className="text-xs text-rose-400">{styleSampleError}</p> : styleSample && <p data-testid="style-sample-summary" className="text-xs text-gray-400">{styleSample.chapters.filter(chapter => chapter.selectedCharacters > 0).length} 章 · {Number(styleSample.sampledCharacters).toLocaleString()} 字 / 约 {Number(styleSample.targetCharacters || 50000).toLocaleString()} 字</p>}
          <div className="flex gap-2">
            <button data-testid="style-sampling-start" onClick={handleStyleRegenerate} disabled={styleSampleLoading || !!styleSampleError || styleSampleIdentity !== styleSamplingIdentity || !styleSample?.sampledCharacters || (styleSamplingMode === 'manual' && !styleChapterNames.length)} className="px-3 py-1 rounded bg-blue-700 text-white text-xs disabled:opacity-40">开始总结</button>
            <button onClick={() => setShowStyleSampling(false)} className="px-2 py-1 text-xs text-gray-400">取消</button>
          </div>
        </div>}
        {regenerating && <div data-testid="style-progress" role="status" className="mb-3 text-xs text-gray-400 flex flex-wrap gap-x-3 gap-y-1">
          <span>{phaseText}</span>
          {tasksTotal > 0 && <span>已完成 {tasksCompleted} / {tasksTotal} 个提取任务</span>}
          {typeof styleProgress?.toolCalls === 'number' && <span>工具活动 {styleProgress.toolCalls} 次</span>}
          {styleProgress?.sampledCharacters > 0 && <span>样本 {Number(styleProgress.sampledCharacters).toLocaleString()} 字</span>}
          <span>已用时 {Math.floor(elapsed / 60)}分{elapsed % 60}秒</span>
        </div>}
        {saveFeedback && <p role="status" className="text-xs text-amber-300 mb-3">{saveFeedback}</p>}
        <div className="text-gray-300 whitespace-pre-wrap leading-relaxed">{text}</div>
      </div>
    );
  }

  return <div className="p-4 text-gray-500">未知数据类型: {dataType}</div>;
}
