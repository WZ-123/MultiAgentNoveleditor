import { styleBody } from '../domain/styleEnvelope.mjs';
import React, { useEffect, useState } from 'react';

function SourceOpinion({ opinion, label }) {
  if (!opinion) return null;
  return <div className="space-y-1 border-l-2 border-amber-500/40 pl-2">
    <p className="text-amber-200">{label}：{opinion.status || '未判断'}（模型意见，仍需审阅）</p>
    {opinion.value && <p className="break-words">候选名称：{opinion.value}</p>}
    {opinion.reason && <p className="text-gray-400">{opinion.reason}</p>}
    {opinion.quote && <blockquote className="whitespace-pre-wrap break-words bg-vscode-bg p-2">{opinion.quote}</blockquote>}
    {/^https?:\/\//.test(opinion.url || '') && <a className="text-blue-300 underline block break-all" href={opinion.url} target="_blank" rel="noreferrer">别名原始来源：{opinion.url}</a>}
  </div>;
}

function SourceEvidence({ source }) {
  if (!source) return null;
  const citations = source.citations?.length ? source.citations : source.quote ? [{ quote: source.quote, quoteExists: source.quoteExists }] : [];
  return <div className="space-y-2">
    {source.source === 'existing-character' && <p className="text-gray-400">来源：作者已有资料</p>}
    {source.claim && <p className="whitespace-pre-wrap break-words">对应事实：{source.claim}</p>}
    {source.location && <p className="text-gray-400 break-words">来源位置：{source.location}</p>}
    {citations.map((citation, index) => <div key={index}>
      <p className="text-gray-400">引文 {index + 1} 核对：{citation.quoteExists === true ? '原文中存在；支持关系仍待审阅' : citation.quoteExists === false ? '未在对应原文中找到，不能据此确认' : '未核验'}</p>
      <blockquote className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words bg-vscode-bg p-2">{citation.quote}</blockquote>
    </div>)}
    {(source.pages || []).map((page, index) => <div key={index} className="space-y-2">
      <p className="break-words">网页：{page.title || page.url}</p>
      <SourceOpinion opinion={page.identityAssessment} label="网页主体判断" />
      {(page.aliasCandidates || []).map((alias, aliasIndex) => <SourceOpinion key={aliasIndex} opinion={alias.evidence} label="检索别名依据" />)}
    </div>)}
  </div>;
}

export function FactReviewDialog({ api, ownerId, reviewId, onComplete, onRetry, retryLabel = '重试未完成的分析', retryDomains }) {
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback,setFeedback]=useState('');
  const [domains,setDomains]=useState(retryDomains||[]);
  useEffect(() => {
    let cancelled = false;
    setReview(null); setError('');
    api.getReview(ownerId, reviewId).then((r) => { if (!cancelled) setReview(r); }).catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [api, ownerId, reviewId]);
  const perform = async (operation) => {
    setBusy(true); setError('');
    try { await operation(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const finish = (approved) => perform(async () => {
    const result = await api.finishReview(ownerId, reviewId, approved);
    onComplete(result);
  });
  const failedCandidates = review?.kind === 'enrichment' ? (review.candidates || []).filter(candidate => candidate._enrichmentStatus === 'failed') : [];
  const unresolved = review?.fields.filter((f) => !(f.id in review.decisions)).length || 0;
  return <div className="fixed inset-0 z-[120] bg-black/70 flex items-center justify-center p-6" role="dialog" aria-label="候选事实审阅" data-testid="fact-review">
    <div className="bg-vscode-panel-bg border border-vscode-panel-border rounded-lg w-[860px] max-w-full max-h-[90vh] flex flex-col p-4 gap-3 text-xs text-gray-300">
      <h2 className="text-base font-semibold">候选事实审阅</h2>
      <p>请核对候选值、引文和来源。选择会自动保存；重新打开项目后可继续。未决定 {unresolved} 项。</p>
      {review?.sourceAssessments?.length > 0 && <details><summary>来源核对意见与未决事项（模型意见）</summary><div className="max-h-40 overflow-y-auto whitespace-pre-wrap">{review.sourceAssessments.map(item => <p key={item.domain} className="my-2">{({characters:'角色',factions:'势力',timeline:'时间线',world:'世界观',outline:'大纲',style:'文风'})[item.domain] || item.domain} · {item.status === 'unresolved' ? '保留未决意见' : '已核对'}：{item.notes}</p>)}</div></details>}
      {review?.kind === 'regeneration' && <p className="text-amber-300">本次包含 {review.candidates?.length || 0} 个角色候选。仅相同 ID 更新原卡；其余作为独立角色，未提及的原卡和记忆保留。完整变更可在下方查看。</p>}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {!review && !error && <p>正在读取审阅记录…</p>}
      {review && <div className="overflow-y-auto min-h-0 space-y-4" style={{ maxHeight: '62vh' }}>
        {failedCandidates.map((candidate, index) => <section key={candidate.id || index} data-testid="enrichment-review-failure" className="border border-rose-800/50 rounded p-3 space-y-1">
          <p className="text-rose-300">{candidate.name || candidate.id}：补全失败，原角色卡保留</p>
          <p className="whitespace-pre-wrap break-words">{candidate._enrichmentError || '未形成可审阅的补全候选'}</p>
        </section>)}
        {review.fields.map((field) => <section key={field.id} className="border border-vscode-panel-border rounded p-3 space-y-2">
          <label className="block font-semibold">{field.label}</label>
          <select data-review-field-id={field.id} aria-label={field.label} disabled={busy || review.state !== 'review'} className="bg-vscode-bg border rounded p-2 w-full" value={field.id in review.decisions ? String(review.decisions[field.id]) : ''} onChange={(e) => {
            const choice = e.target.value;
            if (!choice) return;
            perform(async () => setReview(await api.decideReview(ownerId, reviewId, { [field.id]: choice === 'reject' ? 'reject' : Number(choice) })));
          }}>
            <option value="">请选择确认的候选，或拒绝变更</option>
            {field.candidates.map((c, i) => <option key={i} value={i}>确认候选 {i + 1}</option>)}
            <option value="reject">拒绝此项，保留原值</option>
          </select>
          {field.candidates.map((candidate, i) => <div key={i} className="space-y-1">
            <div className="text-amber-200">候选 {i + 1}{review.kind === 'enrichment' && ' · 身份及字段语义待您裁决；引文存在不等于事实成立'}</div>
            <pre className="whitespace-pre-wrap break-words bg-vscode-bg p-2">{typeof candidate.value === 'boolean' ? field.identity ? '确认网页主体、角色和所属作品一致' : candidate.value ? '是' : '否' : typeof candidate.value === 'string' ? styleBody(candidate.value) : JSON.stringify(candidate.value, null, 2)}</pre>
            {(candidate.sources || []).map((source, index) => <SourceEvidence key={index} source={source} />)}
            {(candidate.sources || []).filter((source) => /^https?:\/\//.test(source?.url || '')).map((source, index) => <a key={index} className="text-blue-300 underline block break-all" href={source.url} target="_blank" rel="noreferrer">打开原始来源：{source.url}</a>)}
            <details><summary>查看来源、原文与位置</summary><pre className="whitespace-pre-wrap break-words p-2">{JSON.stringify(candidate.sources || candidate.evidence || [], null, 2)}</pre></details>
          </div>)}
        </section>)}
        <details><summary>查看完整变更及原始基线</summary><pre className="whitespace-pre-wrap break-words p-2">{JSON.stringify(review.plan.changes, null, 2)}</pre></details>
      </div>}
      {review?.state==='review'&&onRetry&&<details>
        <summary>重新核对的范围与问题</summary>
        <div className="flex flex-wrap gap-3 py-2">{Object.entries({characters:'角色',factions:'势力',timeline:'时间线',world:'世界观',outline:'大纲',style:'文风'}).map(([id,label])=><label key={id}><input type="checkbox" data-recheck-domain={id} disabled={busy} checked={domains.includes(id)} onChange={e=>setDomains(v=>e.target.checked?[...v,id]:v.filter(x=>x!==id))}/>{label}</label>)}</div>
        <textarea data-testid="analysis-review-feedback" aria-label="需要重新核对的问题" value={feedback} maxLength={4000} disabled={busy} onChange={e=>setFeedback(e.target.value)} className="w-full bg-vscode-bg border rounded p-2" rows={3}/>
      </details>}
      <div className="flex flex-wrap justify-end gap-3">
        {review?.state==='review'&&review.fields.filter(f=>!(f.id in review.decisions)&&f.candidates.length===1).length>1&&<button disabled={busy} data-testid="review-select-single-candidates" onClick={()=>perform(async()=>setReview(await api.decideReview(ownerId,reviewId,Object.fromEntries(review.fields.filter(f=>!(f.id in review.decisions)&&f.candidates.length===1).map(f=>[f.id,0])))))}>选择全部单一候选</button>}
        {review?.state === 'review' && onRetry && <button disabled={busy} onClick={()=>onRetry({forceDomains:domains.length?domains:undefined,reviewFeedback:feedback})}>{retryLabel}</button>}
        {review?.state === 'review' ? <><button disabled={busy} onClick={() => finish(false)}>拒绝本次变更</button><button className="bg-blue-700 rounded px-3 py-2 disabled:opacity-40" disabled={busy || unresolved > 0} onClick={() => finish(true)}>确认并保存已审阅内容</button></> : review && <button onClick={() => onComplete(review)}>关闭审阅记录</button>}
      </div>
    </div>
  </div>;
}
