import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Check, ChevronLeft, ChevronRight, Copy, MoreHorizontal, RotateCcw, MessageSquare, Pencil, Plus, Send, ShieldCheck, Square, Trash2, X } from 'lucide-react';
import { ChatMarkdown } from '@/components/ChatMarkdown.jsx';
import { mergeRunState, terminalRun, executionValidationDisplay } from '@/components/chatRunState.mjs';
import { isVisibleToolItem } from '@/domain/nativeChatItems.mjs';

function ToolRecordDetails({ items, className, limit }) {
  const visibleItems = (Array.isArray(items) ? items : [])
    .filter(isVisibleToolItem);
  const displayedItems = limit ? visibleItems.slice(-limit) : visibleItems;
  if (!displayedItems.length) return null;
  return <details className={className}><summary>工具记录</summary>{displayedItems.map((item, i) => <div key={item.id || i}>{item.name || item.tool || item.type} · {displayItemStatus(item.status, item)}</div>)}</details>;
}

function TaskIntentDetails({ constraints }) {
  if(!constraints?.intentBinding||constraints.intentBinding.status!=='bound')return null;
  return <details data-testid="task-intent" className="max-h-64 overflow-y-auto break-words text-xs"><summary>本次请求解析</summary>
    <div>操作：{({unspecified:'讨论',read:'读取',write:'写作',edit:'编辑',review:'审查',roleplay:'角色扮演',outline:'大纲'})[constraints.operation] || constraints.operation}</div>
    <div>保存策略：{({project:'修改项目，按原规则确认保存',chat_only:'仅在聊天作答',read_only:'只读'})[constraints.savePolicy] || '历史任务'}</div>
    <div>目标：{constraints.targetResourceRefs?.join('、') || (constraints.wordCountScope==='new_writing'?'新章节':constraints.wordCountScope==='whole_novel'?'全书':'按请求选择')}</div>
    {(constraints.minBodyCjk!=null||constraints.maxBodyCjk!=null)&&<div>篇幅：{constraints.minBodyCjk??'不限'}–{constraints.maxBodyCjk??'不限'} 字</div>}
    <div>参与角色：{constraints.participantCharacterRefs?.join('、') || '由场景选择'}</div>
    <div>叙述视角：{constraints.narrativePerspective?.mode==='limited'?'有限视角 · '+constraints.narrativePerspective.focusCharacterRef:constraints.narrativePerspective?.mode==='omniscient'?'全知视角':constraints.intentBinding.perspectiveSelection==='per_character'?'逐角色分别作答':'由创作确定'}</div>
    <div>必读资料：{constraints.requiredReadResourceRefs?.length || 0} 项 · 审查：{constraints.reviewRequired?'需要':'未要求'} · 记忆更新：{constraints.memoryUpdateRequired?'需要':'未要求'}</div>
    {constraints.deletionResourceRefs?.length>0&&<div>删除目标：{constraints.deletionResourceRefs.join('、')}</div>}
    {constraints.intentBinding.evidence&&<details><summary>请求原句依据</summary>{[...new Set(Object.values(constraints.intentBinding.evidence).filter(Boolean))].map((quote,index)=><div key={index}>{quote}</div>)}</details>}
  </details>;
}

function id(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function displayItemStatus(status, item) {
  const result = item?.result?.structuredContent;
  if (result?.exists === false) return `未找到资源：${result.resourceRef}`;
  if (result?.ok === false) return `查询失败：${result.error?.message || result.error?.code}`;
  return ({ inProgress: '运行中', running: '运行中', completed: '已完成', failed: '失败', interrupted: '已中断', user_rejected: '用户已拒绝', declined: '未获批准' })[status] || status || '已接收';
}

function progressPhaseLabel(phase) {
  return ({
    'waiting-model': '等待模型响应', reasoning: '推理中', 'tool-running': '工具执行中', 'waiting-approval': '等待批准',
    completed: '执行证据齐全', 'goal-incomplete': '目标尚未完成', 'goal-unverified': '目标缺少验收证据', 'awaiting-review': '客观达标，内容待评阅', failed: '执行失败', interrupted: '已停止',
  })[phase] || '准备中';
}

function chapterLabel(resourceRef) {
  return resourceRef?.startsWith('chapter:') ? resourceRef.slice('chapter:'.length) : '待确定';
}

function NativePatchDiff({ diff }) {
  const lines = String(diff || '').split(/\r?\n/u);
  return (
    <pre data-testid="native-patch-diff" className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/25 p-2 text-[10px] leading-5">
      {lines.map((line, index) => {
        const isAdded = line.startsWith('+') && !line.startsWith('+++');
        const isRemoved = line.startsWith('-') && !line.startsWith('---');
        const className = isAdded
          ? 'block rounded bg-emerald-500/15 px-1 text-emerald-100'
          : isRemoved
            ? 'block rounded bg-rose-500/15 px-1 text-rose-100'
            : line.startsWith('@@')
              ? 'block px-1 text-sky-200'
              : 'block px-1 text-gray-200';
        const testId = isAdded ? 'native-patch-line-added' : isRemoved ? 'native-patch-line-removed' : undefined;
        return <span key={`${index}-${line}`} data-testid={testId} className={className}>{line || ' '}</span>;
      })}
    </pre>
  );
}

function CandidateReview({ review }) {
  if (!review) return null;
  return <div data-testid="candidate-review" data-review-status={review.status} data-review-decision={review.decision || ''} className="my-2 rounded border border-sky-400/20 bg-sky-400/5 p-2 text-xs leading-5">
    <div className="font-medium text-sky-200">{review.status === 'running' ? '正在独立审查未保存候选' : review.status === 'failed' ? '候选审查未完成' : review.decision === 'revise' ? '独立审查：需修订，已退回主模型' : '独立审查：可交用户审阅'}</div>
    <div>{review.summary || review.error}</div>
    {review.report && <details><summary>查看审查意见与限制</summary>
      {review.report.reviews.map((item, index) => <div key={index} className="mt-2"><div>{item.resourceRef}：{item.conclusion}</div>{item.limitations?.map((text,i)=><div key={i}>限制：{text}</div>)}</div>)}
      {review.report.issues.map((issue,index)=><div key={index} className="mt-2 text-amber-100"><div>{issue.contradiction}</div>{issue.evidence?.map((item,i)=><blockquote key={i} className="border-l border-white/20 pl-2">{item.quote}</blockquote>)}</div>)}
      <div className="mt-2 text-gray-400">这是独立模型的意见，引用已对应候选版本；不代表程序证明全文质量。</div>
    </details>}
  </div>;
}

function RoleplayProgress({ execution, novelId, conversationId }) {
  const [opened,setOpened]=useState(false);
  const [page,setPage]=useState(null);
  const [pagination,setPagination]=useState(null);
  const [error,setError]=useState('');
  const roleplay=execution?.roleplay;
  const activeScene=roleplay?.activeTheatre || roleplay;
  const sceneId=activeScene?.id;
  const offset=pagination?.sceneId===sceneId?(pagination?.offset||0):0;
  const setOffset=value=>setPagination({sceneId,offset:value});
  const visiblePage=page?.recordSessionId===sceneId?page:null;
  useEffect(()=>{
    let cancelled=false;
    setPage(null);
    setError('');
    if(opened&&sceneId&&window.mana.codex.getRoleplayRecord){
      window.mana.codex.getRoleplayRecord({runId:execution.runId,novelId,conversationId,offset})
        .then(value=>{if(!cancelled)setPage(value);})
        .catch(e=>{if(!cancelled)setError(e.message);});
    }
    return ()=>{cancelled=true;};
  },[opened,sceneId,activeScene?.eventCount,activeScene?.currentRound,activeScene?.round,activeScene?.pendingResponses,activeScene?.phase,activeScene?.status,execution?.runId,novelId,conversationId,offset]);
  if(!roleplay)return null;
  return <div data-testid="roleplay-progress" className="my-2 rounded border border-violet-400/25 bg-violet-400/5 p-2 text-xs leading-5 break-words">
    <div>角色扮演 · {roleplay.activeTheatre?'交互小剧场 · ':''}{({setup:'导演准备',directing:'导演推进',acting:'角色响应',resolving:'导演裁定',validating:'核对角色提案与裁定',interaction_planning:'交互场景判断',standard_passage:'标准片段写作',theatre:'交互小剧场',composition:'叙事构思',author:'作者整合',reviewing:'全文审查',revising:'全文修订',memory:'各人记录记忆',ready:'正文与记忆候选就绪'})[activeScene.phase]||activeScene.phase} · 第{activeScene.currentRound??activeScene.round}轮 · {activeScene.eventCount}条事件</div>
    {roleplay.historyNotice&&<div className="text-amber-200">{roleplay.historyNotice}</div>}
    {roleplay.profileName&&<div className="text-gray-400">表达配置：{roleplay.profileName}</div>}
    {roleplay.plotPlan?.map(node=><div key={node.id} data-testid="roleplay-plot-node">{node.mandatory?'必需节点':'推进节点'}：{node.goal} · {({pending:'待推进',active:'推进中',completed:'已完成',failed:'未达成'})[roleplay.plotProgress?.find(p=>p.nodeId===node.id)?.status]||'待推进'}</div>)}
    {roleplay.error&&<div className="text-amber-200">{roleplay.error}</div>}
    <details onToggle={e=>setOpened(e.currentTarget.open)}><summary>演绎记录（作者可见，按角色隔离投递）</summary>
      {error&&<div>{error}</div>}{visiblePage?.events?.map(event=><div key={event.id} className="mt-2"><div>{event.description}</div><div className="text-gray-400">客观事件 · {event.kind} · 见闻接收者：{event.recipients.map(ref=>activeScene.participantNames?.[ref]||ref).join('、')||'仅导演'} · 依据：{event.basis}</div></div>)}
      {visiblePage?.perceptions?.map(p=><div key={p.id} className="mt-2 rounded bg-black/10 p-2">个人见闻 · {activeScene.participantNames?.[p.recipient]||p.recipient} · {p.channel}：{p.description}</div>)}
      {visiblePage?.rounds?.map(round=><details key={round.number}><summary>第{round.number}轮导演指导与角色响应</summary>{round.directions?.map(d=><div key={d.characterRef} className="mt-2 text-violet-200">导演 → {activeScene.participantNames?.[d.characterRef]||d.characterRef}：{d.objective}<div className="text-gray-400">动机：{d.motivation} · 停止条件：{d.stopCondition}</div></div>)}{Object.entries(round.proposals||{}).map(([ref,value])=><div key={ref} className="mt-2"><div>{activeScene.participantNames?.[ref]||ref}</div>{value.steps?value.steps.map(step=><div key={step.id}>{({speak:'台词',act:'行动尝试',wait:'等待'})[step.kind]}{step.target?` → ${step.target}`:''}：{step.text||'等待新反馈'} {step.delivery}</div>):<><div>{value.speech}</div><div>行动尝试：{value.action}</div></>}<div>情绪：{value.emotion} · 私下意图：{value.privateIntent}</div>{value.blocker&&<div>冲突：{value.blocker}</div>}</div>)}</details>)}
      <div className="flex gap-3">{offset>0&&<button onClick={()=>setOffset(Math.max(0,offset-20))}>上一页</button>}{visiblePage?.nextOffset!=null&&<button onClick={()=>setOffset(page.nextOffset)}>下一页</button>}</div>
    </details>
  </div>;
}

function ConfirmationCard({ request, onResolve }) {
  const [busy, setBusy] = useState(false);
  const preview = request?.arguments?.preview || [];
  const previewed = new Set(preview.map(item => item.resourceRef).filter(Boolean));
  const nativeChanges = (request?.arguments?.nativeChanges || []).filter(item => !previewed.has(item.resourceRef));
  const resolve = async (accept) => {
    setBusy(true);
    try { await onResolve(request.confirmationId, accept); } finally { setBusy(false); }
  };
  return (
    <div data-testid="codex-confirmation-card" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
      <div className="font-semibold text-amber-100">等待确认：{request.tool}</div>
      <div className="mt-1 text-gray-300">{request.arguments?.reason || '确认后才会写入小说资源。'}</div>
      <CandidateReview review={request.arguments?.candidateReview} />
      <div className="mt-2 max-h-56 space-y-2 overflow-auto">
        {preview.map((item) => (
          <details key={item.resourceRef} className="rounded border border-white/10 bg-black/20 p-2">
            <summary className="cursor-pointer text-gray-200">{item.resourceRef} · {item.mode}</summary>
            <div className="mt-2 grid gap-2">
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded bg-rose-950/20 p-2 text-[10px] text-rose-100">{item.before ?? '（不存在）'}</pre>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded bg-emerald-950/20 p-2 text-[10px] text-emerald-100">{item.after ?? '（删除）'}</pre>
            </div>
          </details>
        ))}
        {nativeChanges.map((item, index) => (
          <details key={item.path || item.filePath || index} open className="rounded border border-white/10 bg-black/20 p-2">
            <summary className="cursor-pointer text-gray-200">{item.resourceRef || item.path || item.filePath || item.name || `原生文件变更 ${index + 1}`}</summary>
            <div className="mt-1 text-[10px] text-gray-500">{item.path || item.filePath || ''}</div>
            <NativePatchDiff diff={typeof item === 'string' ? item : item.diff || JSON.stringify(item, null, 2)} />
          </details>
        ))}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button disabled={busy} onClick={() => resolve(false)} className="flex items-center gap-1 rounded border border-white/10 px-3 py-1.5 text-gray-300 hover:bg-white/5"><X size={12} />拒绝</button>
        <button disabled={busy} onClick={() => resolve(true)} className="flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-500"><Check size={12} />确认写入</button>
      </div>
    </div>
  );
}

function storedValue(key, fallback) {
  try { return JSON.parse(sessionStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveValue(key, value) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* session storage can be unavailable */ } }

function ExecutionResult({ execution }) {
  if (!execution) return <div className="mt-2 text-[10px] text-gray-500">无执行记录</div>;
  const resources = execution.savedResources || [];
  const validation = executionValidationDisplay(execution);
  const activityText = [execution.activityText, ...validation.historicalErrors.map(item => `补丁校验未通过：${item.message}`)].filter(Boolean).join('\n');
  return <div data-testid="execution-result" className="mt-2 border-t border-white/10 pt-2 text-xs text-gray-400">
    <div>{execution.userRejection ? '本次修改已拒绝' : ({ completed: '本回合已结束', failed: '执行失败', interrupted: '已停止', finalizing: '正在保存结果' })[execution.status] || '执行中'} · {resources.length ? `已保存 ${resources.length} 项修改` : '无正式保存记录'}</div>
    {execution.userRejection && <div data-testid="chat-rejection-receipt" className="my-2 text-amber-200">本次差异已拒绝，未保存。可直接输入修改意见后重新提案。<details><summary>查看被拒候选</summary>{execution.userRejection.changes?.map(change=><div key={change.resourceRef}><div>{change.resourceRef}</div><pre className="max-h-48 overflow-auto whitespace-pre-wrap">{change.afterContent}</pre></div>)}</details></div>}
    {(execution.candidateReviews || []).map((review,index)=><CandidateReview key={review.key||index} review={review} />)}
    {activityText && <details data-testid="task-activity"><summary>查看执行过程</summary><div className="whitespace-pre-wrap">{activityText}</div></details>}
    {resources.map((r, i) => <div key={`${r.resourceRef}-${i}`} className="text-emerald-300">{r.resourceRef} · {r.mode || '已提交'}</div>)}
    {execution.error && <div className="text-rose-300">{execution.error}</div>}
    {validation.activeErrors.map((item, index) => <div key={`validation-${index}`} className="text-amber-200">补丁校验未通过：{item.message}</div>)}
    {execution.status !== 'completed' && resources.length > 0 && <div>此前保存已保留，后续内容未完成。</div>}
    {execution.taskResult?.schemaVersion === 2 ? <>
      <div data-testid="task-objective-status">执行核验：{({ met: '执行证据齐全', incomplete: '目标尚未完成', not_evaluated: '未设置可验证目标' })[execution.taskResult.objective?.status]}</div>
      {execution.taskResult.checks?.wordCount?.status !== 'not_requested' && execution.taskResult.checks?.wordCount && <div data-testid="task-word-count">
        正文字数：{execution.taskResult.checks.wordCount.actual} · 目标 {execution.taskResult.checks.wordCount.minimum ?? '不限'}–{execution.taskResult.checks.wordCount.maximum ?? '不限'} · 容差 {Math.round(execution.taskResult.checks.wordCount.toleranceRatio * 100)}%
        {execution.taskResult.checks.wordCount.status === 'met' ? ' · 达标' : execution.taskResult.checks.wordCount.status === 'below_target' ? ` · 尚差 ${execution.taskResult.checks.wordCount.belowBy} 字，目标尚未完成` : ` · 超出 ${execution.taskResult.checks.wordCount.aboveBy} 字，目标尚未完成`}
      </div>}
      {execution.taskResult.objective?.unmet?.some(reason => ['targets_not_saved', 'no_current_commit', 'saved_version_changed'].includes(reason)) && <div>部分目标缺少当前有效的提交证据。</div>}
      {execution.taskResult.checks?.requiredWrites?.missingResourceRefs.length>0 && <div>尚未保存所需资料：{execution.taskResult.checks.requiredWrites.missingResourceRefs.join('、')}</div>}
      {execution.taskResult.checks?.requiredReads?.missingResourceRefs.length>0 && <div data-testid="task-required-reads">尚未读取必需资料：{execution.taskResult.checks.requiredReads.missingResourceRefs.join('、')}</div>}
      <TaskIntentDetails constraints={execution.taskResult.constraints} />
      {execution.taskResult.checks?.memoryScope && <div data-testid="task-memory-scope">角色记忆范围：{execution.taskResult.checks.memoryScope.status==='bound'?`已绑定 ${execution.taskResult.checks.memoryScope.participantCharacterRefs.length} 位参与角色`:'尚未绑定参与角色，不能判定记忆任务完成'}</div>}
      {execution.taskResult.checks?.semanticReview?.blockingIssues?.length>0 && <details data-testid="task-hard-issues"><summary>本任务待解决的硬冲突（{execution.taskResult.checks.semanticReview.blockingIssues.length} 项）</summary>{execution.taskResult.checks.semanticReview.blockingIssues.map(issue=><div key={issue.issueId}>{issue.issueId}：{issue.contradiction}</div>)}</details>}
      {execution.taskResult.checks?.narrativeAudit && <details data-testid="task-narrative-audit"><summary>内容审查：{({missing:'尚未提交',failed:'只读审查失败',incomplete:'所需审查范围或报告不完整',reported:'已提交模型审查意见'})[execution.taskResult.checks.narrativeAudit.status]}</summary><div>审查资源 {execution.taskResult.checks.narrativeAudit.reviewedResourceRefs?.length || 0}/{execution.taskResult.checks.narrativeAudit.requestedResourceRefs?.length || 0} 项</div>{execution.taskResult.checks.narrativeAudit.error&&<div>{execution.taskResult.checks.narrativeAudit.error}</div>}{execution.taskResult.checks.narrativeAudit.errors?.map((error,index)=><div key={index}>{error}</div>)}{execution.taskResult.checks.narrativeAudit.limitations?.map((text,index)=><div key={'limit-'+index}>待核实：{text}</div>)}<div>引用与版本核验不代表程序证明全文无错，内容判断见审查意见。</div></details>}
      {execution.taskResult.reusedSavedResources?.length > 0 && <div>继续原任务 · 核对此前 {execution.taskResult.reusedSavedResources.length} 项保存证据</div>}
      {execution.taskResult.checks?.review && <div data-testid="task-review-status">
        审校流程：{execution.taskResult.checks.review.status === 'completed' ? '所需资源与报告覆盖已核验，内容结论见报告。' : '尚未完成所需范围的读取或证据报告。'}
        {execution.taskResult.checks.review.missingResourceRefs?.length > 0 && <details><summary>缺少 {execution.taskResult.checks.review.missingResourceRefs.length} 项审校证据</summary>{execution.taskResult.checks.review.missingResourceRefs.join('、')}</details>}
        {execution.taskResult.checks.review.missingSourceKinds?.length > 0 && <div>缺少设定依据：{execution.taskResult.checks.review.missingSourceKinds.map(kind => ({ character: '人物资料', world: '世界观', style: '文风' })[kind]).join('、')}</div>}
        {execution.taskResult.checks.review.reportStatus === 'missing_or_invalid' && <div>缺少有效的结构化审校报告。</div>}
        {execution.taskResult.checks.review.incompleteCoverageRefs?.length>0 && <div>报告声称已覆盖，但未完整读取：{execution.taskResult.checks.review.incompleteCoverageRefs.join('、')}</div>}
        {execution.taskResult.checks.review.unverifiedEvidence?.map((item, index) => <div key={`${item.issueId}-${index}`}>
          {item.resourceRef} {item.location}：{({ source_changed: '引用版本已变化', quote_not_at_location: '所标行号中未找到该原文', source_not_read: '缺少该原文的实际读取记录', invalid_evidence: '证据格式或定位无效' })[item.reason]}
        </div>)}
        {execution.taskResult.evidence?.reviewRecord?.parsed && <details data-testid="task-review-report"><summary>查看审校报告（{execution.taskResult.evidence.reviewRecord.issues.length} 项问题）</summary>
          <div>报告覆盖：{execution.taskResult.evidence.reviewRecord.coverageClaimed.join('、')}</div>
          {execution.taskResult.evidence.reviewRecord.issues.map(issue => <div key={issue.issueId} className="mt-2">
            <div>{issue.issueId} · {({hard:'硬冲突',suspicion:'可疑点',preference:'偏好'})[issue.severity]} · {issue.status === 'closed' ? '已关闭' : '待处理'}</div>
            <div>{issue.contradiction}</div>
            {issue.evidence.map((item,index) => <div key={index}>{item.resourceRef} {item.location} · {item.verified ? '引文已核验' : '引文未核验'}<blockquote>{item.quote}</blockquote></div>)}
          </div>)}
          {!execution.taskResult.evidence.reviewRecord.issues.length && <div>本次报告未列出问题。</div>}
        </details>}
      </div>}
      {(execution.taskResult.constraints.requiresCompleteEnding || ['write', 'edit', 'outline'].includes(execution.taskResult.constraints.operation)) && <div data-testid="task-content-review">
        {execution.taskResult.constraints.requiresCompleteEnding && <div data-testid="task-ending-status">
          完整结局评阅：{({ passed: '独立模型评阅通过', failed: '独立模型评阅未通过', unknown: '依据不足，尚不能判断', stale: '评阅所依据的版本已变化，需重新评阅', required_not_evaluated: '等待独立评阅' })[execution.taskResult.contentReview?.ending?.status] || '等待独立评阅'}。
          {execution.taskResult.contentReview?.ending?.rationale && <details><summary>查看结局评阅理由</summary>{execution.taskResult.contentReview.ending.rationale}</details>}
        </div>}
        {execution.taskResult.checks?.review?.status === 'completed' ? '审校报告已记录；内容质量仍需独立判断。' : '未记录已完成的内容审校。'}
      </div>}
    </> : execution.taskResult && <div>历史目标判定：{execution.taskResult.goalVerified ? '宿主检查通过；字数与内容质量未分别验收' : '尚未验证完整目标'}</div>}
  </div>;
}

export function AiChatPanel({ editorContext, onBeforeSendMessage, onOpenModelSettings, onOpenFeedback }) {
  const mana = window.mana;
  const novelId = editorContext?.novelId || null;
  const projectKey = `mana-chat:${novelId || 'none'}`;
  const [activeId, setActiveId] = useState(() => storedValue(`${projectKey}:active`, ''));
  const [threads, setThreads] = useState([]);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState({ text: '' });
  const [snapshot, setSnapshot] = useState(null);
  const [status, setStatus] = useState({ ready: false });
  const [authorization, setAuthorization] = useState(null);
  const [authorizationBusy, setAuthorizationBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [lastAttempt, setLastAttempt] = useState(null);
  const [error, setError] = useState('');
  const [sidebar, setSidebar] = useState(false);
  const [messageEdit, setMessageEdit] = useState(null);
  const [editBusy, setEditBusy] = useState(false);
  const [historyView, setHistoryView] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [menuId, setMenuId] = useState(null);
  const historyRef = useRef(null);
  const historyLoadVersion = useRef(0);
  const listVersion = useRef(0);
  const localDeletions = useRef(new Set());
  const ignoredRuns = useRef(new Set());
  const scrollerRef = useRef(null);
  const scrollPositions = useRef(new Map());
  const restoreScroll = useRef(null);
  const preserveScroll = useRef(false);
  const editingMutation = useRef(false);
  const [clock, setClock] = useState(Date.now());
  const sending = useRef(false);
  const activeRef = useRef(activeId);
  const loadVersion = useRef(0);
  const endRef = useRef(null);
  const draftKey = `${projectKey}:draft:${activeId || 'new'}`;
  const run = snapshot && !terminalRun(snapshot) ? snapshot : null;
  const confirmation = run?.confirmation;
  const progress = snapshot?.progress;
  activeRef.current = activeId;

  const changeDraft = useCallback(value => {
    const next = { ...value, revision: id('draft') };
    setDraft(next); saveValue(draftKey, next);
  }, [draftKey]);
  const changeMessageEdit = useCallback(value => {
    setMessageEdit(value); saveValue(`${draftKey}:message-edit`, value);
  }, [draftKey]);
  const loadThreads = useCallback(async () => {
    const version = ++listVersion.current;
    const list = await mana.chatHistory.listThreads(novelId);
    if (version !== listVersion.current) return null;
    setThreads(list || []);
    return list || [];
  }, [mana, novelId]);
  const applyHistory = useCallback(result => {
    if (!result || activeRef.current !== result.id || String(result.novelId || '') !== String(novelId || '')) return false;
    if (historyRef.current?.id === result.id && Number(historyRef.current.revision || 0) > Number(result.revision || 0)) return false;
    if (preserveScroll.current && historyRef.current?.currentNodeId !== result.currentNodeId) restoreScroll.current = scrollPositions.current.get(`${result.id}:${result.currentNodeId || '$root'}`) ?? 0;
    historyRef.current = result;
    const included = new Set((result.branch || []).map(message => message.runtimeTaskRunId));
    ignoredRuns.current = new Set((result.messages || []).map(message => message.runtimeTaskRunId).filter(runId => runId && !included.has(runId)));
    setHistoryView(result); setMessages(result.branch || []);
    return true;
  }, [novelId]);
  const refreshHistory = useCallback(async (conversationId, withState = false) => {
    if (conversationId !== activeRef.current) return null;
    const version = ++historyLoadVersion.current;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await mana.chatHistory.getThread(conversationId);
      const state = withState ? await mana.codex.getConversationState({ conversationId }) : null;
      if (version !== historyLoadVersion.current) return null;
      if (withState && state.historyRevision != null && state.historyRevision !== result?.revision) continue;
      if (!applyHistory(result)) return null;
      if (withState) setSnapshot(old => old?.runId === state.run?.runId ? mergeRunState(old, state.run) : state.run);
      if (withState && ['failed', 'interrupted'].includes(state.run?.status) && !state.run.historyRequestEdited && state.run.retryRequest) {
        setLastAttempt({ ...state.run.retryRequest, runId: state.run.runId });
      }
      return { thread: result, run: state?.run };
    }
    return null;
  }, [mana, applyHistory]);

  useEffect(() => {
    let cancelled = false;
    loadThreads().then(list => {
      if (cancelled || !list || list.some(t => t.id === activeRef.current)) return;
      const newKey = `${projectKey}:draft:new`;
      if (!activeRef.current && (storedValue(newKey, null)?.text || storedValue(`${newKey}:message-edit`, null))) return;
      setActiveId(list[0]?.id || '');
    }).catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [loadThreads, projectKey]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => mana.codex.status().then(value => { if (!cancelled) setStatus(value); }).catch(e => { if (!cancelled) setError(e.message); });
    refresh(); const off = mana.modelConfig?.onChanged?.(refresh);
    return () => { cancelled = true; off?.(); };
  }, [mana]);

  // Subscribe before loading the snapshot. Versions keep late replies from replacing new events.
  useEffect(() => mana.codex.onEvent(event => {
    if (event.type === 'writing_authorization_changed' && event.novelId === novelId) setAuthorization(event.authorization);
    if (!event.conversationId || event.conversationId !== activeRef.current) return;
    if (String(event.novelId || '') !== String(novelId || '')) return;
    if (ignoredRuns.current.has(event.runId)) return;
    if (event.runState) setSnapshot(old => mergeRunState(old, event.runState));
    if (event.type === 'checkpoint_failed') setError(event.error || '结果保存失败');
    if (['turn_completed', 'turn_failed', 'turn_interrupted'].includes(event.type)) {
      setError(event.error || '');
      refreshHistory(event.conversationId, true).catch(e => { if (activeRef.current === event.conversationId) setError(e.message); });
      loadThreads().catch(() => {});
    }
  }), [mana, novelId, refreshHistory, loadThreads]);
  useEffect(() => {
    const version = ++loadVersion.current;
    saveValue(`${projectKey}:active`, activeId);
    setDraft(storedValue(draftKey, { text: '' }));
    historyRef.current = null; ignoredRuns.current = new Set(); setHistoryView(null);
    setSnapshot(null); setMessages([]); setMessageEdit(storedValue(`${draftKey}:message-edit`, null)); setDeleteTarget(null); setMenuId(null); setError(''); setLastAttempt(storedValue(`${draftKey}:attempt`, null));
    if (!activeId) return undefined;
    const refresh = async () => {
      const result = await refreshHistory(activeId, true);
      if (version !== loadVersion.current || !result) return;
      if (result.run?.error) setError(result.run.error);
    };
    refresh().catch(e => { if (version === loadVersion.current) setError(e.message); });
    const focus = () => refresh().catch(e => { if (version === loadVersion.current) setError(e.message); });
    const offChapter = mana.novel?.onChapterChanged?.(event => { if (String(event.novelId || '') === String(novelId || '')) focus(); });
    window.addEventListener('focus', focus); window.addEventListener('online', focus);
    return () => { loadVersion.current++; offChapter?.(); window.removeEventListener('focus', focus); window.removeEventListener('online', focus); };
  }, [activeId, draftKey, mana, novelId, projectKey, editorContext?.resourceRef, refreshHistory]);
  useEffect(() => mana.chatHistory.onChanged?.(event => {
    if (String(event.novelId || '') !== String(novelId || '')) return;
    if (['create','rename','delete'].includes(event.type)) loadThreads().catch(() => {});
    if (event.threadId !== activeRef.current) return;
    if (event.type === 'delete') {
      const key = `${projectKey}:draft:${event.threadId}`;
      if (!localDeletions.current.has(event.threadId)) {
        saveValue(`${projectKey}:draft:new`, storedValue(key,{ text: '' }));
        saveValue(`${projectKey}:draft:new:message-edit`, storedValue(`${key}:message-edit`,null));
      }
      activeRef.current = '';
      setActiveId('');
      return;
    }
    refreshHistory(event.threadId, true).catch(e => { if (activeRef.current === event.threadId) setError(e.message); });
    if (['select-branch', 'delete-reply', 'undo-delete', 'edit'].includes(event.type)) {
      preserveScroll.current = true;
      saveValue(`${projectKey}:draft:${event.threadId}:attempt`, null);
      setLastAttempt(null);
    }
  }), [mana, novelId, projectKey, refreshHistory, loadThreads]);
  useEffect(() => {
    let cancelled = false;
    if (novelId) mana.codex.getWritingAuthorization(novelId).then(v => { if (!cancelled) setAuthorization(v); }).catch(e => setError(e.message));
    return () => { cancelled = true; };
  }, [mana, novelId]);
  useEffect(() => {
    const handler = event => {
      const value = { revision: id('draft'), text: String(event.detail?.text || ''), skillName: event.detail?.skillName, executionMode:event.detail?.executionMode,
        editorContext: event.detail?.editorContext, editScope: event.detail?.editScope };
      const target = event.detail?.novelId || novelId;
      const key = `mana-chat:${target || 'none'}`;
      const threadId = storedValue(`${key}:active`, '');
      saveValue(`${key}:draft:${threadId || 'new'}`, value);
      if (String(target || '') === String(novelId || '')) setDraft(value);
    };
    window.addEventListener('mana:codex-prompt', handler);
    return () => window.removeEventListener('mana:codex-prompt', handler);
  }, [novelId]);
  useEffect(() => { if (!run) return undefined; const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, [run?.runId]);
  useEffect(() => {
    if (restoreScroll.current != null && scrollerRef.current) {
      scrollerRef.current.scrollTop = restoreScroll.current;
      restoreScroll.current = null;
    } else if (!preserveScroll.current) endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, snapshot?.text, confirmation]);

  const startChatAttempt = useCallback(async attempt => {
    const context = await mana.codex.resolveChatContext(attempt);
    Object.assign(attempt, context);
    if (activeRef.current === attempt.conversationId) setLastAttempt(attempt);
    saveValue(`${projectKey}:draft:${attempt.conversationId}:attempt`, attempt);
    if (context.editorContext.resourceRef || context.editorContext.chapterFileName) await onBeforeSendMessage?.(context.editorContext);
    await mana.codex.startTurn(attempt);
  }, [mana, onBeforeSendMessage, projectKey]);

  const send = useCallback(async (retry = false) => {
    if (sending.current || editingMutation.current || messageEdit || deleteTarget || run) return;
    const text = retry && lastAttempt ? lastAttempt.text : draft.text.trim();
    if (!text) return;
    sending.current = true; setPreparing(true); setError('');
    preserveScroll.current = false;
    let attempt = retry && lastAttempt ? { ...lastAttempt } : null;
    const retryRevision = historyRef.current?.revision;
    try {
      if (attempt) {
        const known = await mana.codex.getRunState({ runId: attempt.runId });
        if (activeRef.current !== attempt.conversationId || historyRef.current?.revision !== retryRevision) throw new Error('对话分支已变化，请从当前消息重新生成');
        if (known && !terminalRun(known)) { setSnapshot(old => mergeRunState(old, known)); return; }
        if (known?.status === 'completed') {
          await refreshHistory(attempt.conversationId, true);
          setError(''); setLastAttempt(null);
          saveValue(`${projectKey}:draft:${attempt.conversationId}:attempt`, null);
          return;
        }
        // A user-requested retry is a new attempt; the stored user message is reused.
        if (known) {
          attempt.retryFromRunId = known.runId;
          if (attempt.continueFromRunId && known.taskResult && !known.taskResult.goalVerified && known.taskResult.goalStatus !== 'unverified') attempt.continueFromRunId = known.runId;
          attempt.runId = id('run');
          if (known.historyPrepared) { attempt.userMessageId = known.userMessageId; attempt.taskId = known.taskId || attempt.runId; delete attempt.historyAction; }
        }
        attempt.expectedHistoryRevision = retryRevision;
      }
      let conversationId = attempt?.conversationId || activeId;
      if (!conversationId) {
        const thread = await mana.chatHistory.createThread({ title: text.slice(0, 28), novelId });
        conversationId = thread.id;
        const pendingKey = `${projectKey}:draft:new`;
        saveValue(`${projectKey}:draft:${conversationId}`, storedValue(pendingKey, draft));
        saveValue(pendingKey, null);
        if (activeRef.current === activeId) { activeRef.current = conversationId; setActiveId(conversationId); }
      }
      attempt ||= { runId: id('run'), userMessageId: id('msg'), conversationId, novelId, persistence: 'chat', text,
        expectedHistoryRevision: historyRef.current?.id === conversationId ? historyRef.current.revision : undefined,
        continueFromRunId: draft.continueFromRunId,
        executionMode: draft.executionMode, skillName: draft.skillName, editorContext: draft.editorContext || editorContext, editScope: draft.editScope || { mode: 'unrestricted' },
         };
      await startChatAttempt(attempt);
      const submittedKey = `${projectKey}:draft:${conversationId}`;
      const sameDraft = current => JSON.stringify(current) === JSON.stringify(draft);
      if (!attempt.originHistory && (!retry || draft.text.trim() === attempt.text) && sameDraft(storedValue(submittedKey, draft))) {
        saveValue(submittedKey, { text: '' });
        if (activeRef.current === conversationId) setDraft(current => sameDraft(current) ? { text: '' } : current);
      }
      const state = await mana.codex.getRunState({ runId: attempt.runId });
      if (activeRef.current === conversationId) setSnapshot(old => mergeRunState(old, state));
      await refreshHistory(conversationId); await loadThreads();
    } catch (e) {
      if (activeRef.current === (attempt?.conversationId || activeId)) setError(e.message || String(e));
      if (attempt) {
        if (activeRef.current === attempt.conversationId) setLastAttempt(attempt);
        try {
          const state = await mana.codex.getRunState({ runId: attempt.runId });
          if (activeRef.current === attempt.conversationId) setSnapshot(old => mergeRunState(old, state));
          await refreshHistory(attempt.conversationId);
        } catch { /* Keep the request identity until the host can be queried. */ }
      }
    } finally { sending.current = false; setPreparing(false); }
  }, [run, messageEdit, deleteTarget, lastAttempt, draft, editorContext, novelId, startChatAttempt, activeId, projectKey, mana, refreshHistory, loadThreads]);

  const saveMessageEdit = async () => {
    if (!messageEdit || run || sending.current || editingMutation.current) return;
    const conversationId = activeId;
    const edit = messageEdit;
    editingMutation.current = true; setEditBusy(true); setError('');
    try {
      await mana.chatHistory.editMessage(conversationId, edit.id, edit.text, { novelId, expectedRevision: edit.revision });
      saveValue(`${draftKey}:attempt`, null);
      await refreshHistory(conversationId, true);
      if (activeRef.current === conversationId) {
        changeMessageEdit(null);
        // A retry belongs to the original history, not the edited conversation.
        setLastAttempt(null);
      }
      await loadThreads();
    } catch (e) {
      if (activeRef.current === conversationId) setError(e.message || String(e));
      await refreshHistory(conversationId).catch(() => {});
      // Keep the draft and its original revision. A stale edit must be opened
      // against the new history explicitly, never silently overwrite it.
    }
    finally { editingMutation.current = false; setEditBusy(false); }
  };

  const generateFrom = async (message, editedText) => {
    if (run || sending.current || editingMutation.current || !status.ready) return;
    const sourceId = message.role === 'user' ? message.id : message.tree?.sourceUserId;
    const source = historyRef.current?.messages?.find(item => item.id === sourceId);
    if (!source) { setError('找不到对应用户消息，请刷新对话'); return; }
    const conversationId = activeId;
    const attempt = { runId: id('run'), userMessageId: id('msg'), conversationId, novelId, persistence: 'chat', originHistory: true,
      text: editedText == null ? source.text : editedText,
      historyAction: { kind: editedText == null ? 'regenerate' : 'edit-send', messageId: source.id,
        expectedRevision: messageEdit?.revision ?? historyRef.current.revision } };
    sending.current = true; preserveScroll.current = false; setPreparing(true); setError(''); setSnapshot(null); setMenuId(null);
    try {
      await startChatAttempt(attempt);
      if (activeRef.current === conversationId) changeMessageEdit(null);
      await refreshHistory(conversationId);
      const state = await mana.codex.getRunState({ runId: attempt.runId });
      if (activeRef.current === conversationId) setSnapshot(old => mergeRunState(old, state));
      await loadThreads();
    } catch (e) {
      await refreshHistory(conversationId).catch(() => {});
      const state = await mana.codex.getRunState({ runId: attempt.runId }).catch(() => null);
      if (activeRef.current === conversationId) {
        setError(e.message || String(e));
        if (state) setSnapshot(old => mergeRunState(old, state));
        if (state?.historyPrepared) changeMessageEdit(null);
      }
    } finally { sending.current = false; setPreparing(false); }
  };

  const mutateHistory = async (method, target, scope) => {
    if (run || sending.current || editingMutation.current || messageEdit) return;
    const conversationId = activeId;
    const options = { novelId, expectedRevision: method === 'deleteReply' ? deleteTarget?.revision : historyRef.current?.revision };
    const oldLeaf = historyRef.current?.currentNodeId || '$root';
    if (scrollerRef.current) scrollPositions.current.set(`${conversationId}:${oldLeaf}`, scrollerRef.current.scrollTop);
    preserveScroll.current = true;
    editingMutation.current = true; setEditBusy(true); setError(''); setMenuId(null);
    try {
      const result = method === 'deleteReply' ? await mana.chatHistory.deleteReply(conversationId, target, scope, options)
        : await mana.chatHistory[method](conversationId, target, options);
      saveValue(`${projectKey}:draft:${conversationId}:attempt`, null);
      if (activeRef.current === conversationId) {
        restoreScroll.current = scrollPositions.current.get(`${conversationId}:${result.currentNodeId || '$root'}`) ?? 0;
        historyLoadVersion.current++;
        applyHistory(result); setSnapshot(null); setLastAttempt(null); setDeleteTarget(null);
        if (draft.continueFromRunId) changeDraft({ ...draft, continueFromRunId: undefined });
      }
      await refreshHistory(conversationId, true);
      await loadThreads();
    } catch (e) {
      if (activeRef.current === conversationId) setError(e.message || String(e));
      await refreshHistory(conversationId).catch(() => {});
    } finally { editingMutation.current = false; setEditBusy(false); }
  };

  const beginEdit = message => {
    setMenuId(null); setError('');
    changeMessageEdit({ id: message.id, role: message.role, original: message.text || '', text: message.text || '', revision: historyRef.current?.revision });
  };

  const toggleAuthorization = async () => {
    if (!novelId || authorizationBusy) return;
    setAuthorizationBusy(true);
    try { setAuthorization(authorization?.granted ? await mana.codex.revokeWritingAuthorization(novelId) : await mana.codex.setWritingAuthorization(novelId, 'append-prose')); }
    catch (e) { setError(e.message); } finally { setAuthorizationBusy(false); }
  };
  const deleteThread = async threadId => {
    localDeletions.current.add(threadId);
    try {
      await mana.chatHistory.deleteThread(threadId);
      if (activeRef.current === threadId) { activeRef.current = ''; setActiveId(''); }
      await loadThreads();
    } catch (e) { setError(e.message); }
    finally { localDeletions.current.delete(threadId); }
  };
  const createThread = async () => {
    try { const thread = await mana.chatHistory.createThread({ title: '新对话', novelId }); setActiveId(thread.id); setSidebar(false); await loadThreads(); }
    catch (e) { setError(e.message); }
  };
  const visible = messages.filter(m => ['user', 'assistant'].includes(m.role) && !m.isStreaming);
  const displayError = error || (!run && ['failed', 'interrupted'].includes(snapshot?.status) ? snapshot.error : '');
  const treeBusy = !!run || preparing || editBusy || !!messageEdit || !!deleteTarget;
  const capability = run ? ({ preparing: '正在准备工具', 'project-tools': '本回合项目工具可用', 'text-only': '本回合仅文本，不能读写项目' })[run.capability]
    : novelId && status.toolStatus === 'ok' ? '项目工具待启动' : '仅文本，不能读写项目';

  return <div data-testid="codex-chat-panel" data-run-id={snapshot?.runId || ''} data-run-state={snapshot?.status || 'idle'} className="relative flex h-full min-h-0 bg-[#171717] text-gray-200">
    {sidebar && <aside className="absolute inset-y-0 left-0 z-20 w-64 overflow-auto border-r border-white/10 bg-[#181818] p-2 shadow-xl">
      <div className="flex justify-between"><span>对话</span><button aria-label="关闭对话列表" onClick={() => setSidebar(false)}><ChevronLeft size={15} /></button></div>
      <button disabled={!!messageEdit || editBusy || preparing} title={messageEdit ? '请先保存或取消消息编辑' : '新对话'} onClick={createThread} className="my-2 flex gap-2 p-2 disabled:opacity-40"><Plus size={13} />新对话</button>
      {threads.map(t => <div key={t.id} data-thread-id={t.id} className={`flex rounded ${t.id === activeId ? 'bg-white/10' : ''}`}>
        <button disabled={!!messageEdit || editBusy || preparing} title={messageEdit ? '请先保存或取消消息编辑' : t.title} onClick={() => { setActiveId(t.id); setSidebar(false); }} className="min-w-0 flex-1 truncate p-2 text-left text-xs disabled:opacity-40">{t.title}</button>
        <button aria-label="删除对话" disabled={t.id === activeId && (treeBusy || sending.current)} className="p-2 disabled:opacity-40" onClick={() => deleteThread(t.id)}><Trash2 size={12} /></button>
      </div>)}
    </aside>}
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-2 py-1">
        <button aria-label="对话列表" onClick={() => setSidebar(true)}><MessageSquare size={14} /></button>
        <span data-testid="codex-status" data-capability={run?.capability || 'idle'} className="text-[10px] text-emerald-300">{status.ready ? `${status.modelId}${(run?.reasoningEffort||status.reasoningEffort)?` · ${run?.reasoningEffort||status.reasoningEffort}`:''} · ${capability}` : '连接未就绪'}</span>
        <div className="flex shrink-0 items-center gap-2 text-[10px]">
          {novelId && <button data-testid="writing-authorization-toggle" disabled={authorizationBusy} onClick={toggleAuthorization} title="仅新章和章末追加可自动保存" className="flex items-center gap-1"><ShieldCheck size={11} />{authorization?.granted ? '新增正文已允许' : '逐次确认'}</button>}
          <button data-testid="chat-feedback-open" onClick={() => onOpenFeedback?.({
            currentNovelId: novelId, editorContext, activeThread: threads.find(t => t.id === activeId),
            sessionId: snapshot?.sessionId, messages, status: snapshot?.status || 'idle', uiError: error,
            runtimeDriver: 'codex-native', model: status.modelId,
          })}>反馈</button>
          <button onClick={onOpenModelSettings}>模型</button>
        </div>
      </div>
      {run?.workflow && <div data-testid="chat-workflow-progress" data-phase={run.workflow.phase} className="border-b border-white/10 px-3 py-2 text-xs text-sky-200">{run.workflow.message}</div>}
      {run?.narrativeReview?.status==='running' && <div data-testid="narrative-review-running" className="border-b border-white/10 px-3 py-2 text-xs text-amber-200">自查工具正在对冻结资料执行一次只读分析。</div>}
      {run?.taskConstraints?.intentBinding?.status==='resolving' && <div data-testid="task-intent-running" className="border-b border-white/10 px-3 py-2 text-xs text-amber-200">正在理解本次请求及操作、范围和保存要求。</div>}
      {run?.taskConstraints?.intentBinding?.status==='bound' && <div className="border-b border-white/10 px-3 py-2"><TaskIntentDetails constraints={run.taskConstraints}/></div>}
      {run?.preparationStage && <div data-testid="writing-stage-status" className="border-b border-white/10 px-3 py-2 text-xs text-amber-200">{({preparing:'正在根据本次资料准备写作候选，尚未保存。',reviewing:'正在独立审查当前候选，尚未保存。',revising:'正在根据具体缺项进行一次定向修订，尚未保存。',prepared:'候选已准备，正在核对提交依据。',native_commit:'候选已冻结，正在提交；是否保存以正式回执为准。',readback_complete:'候选已正式保存并读回。',rejected:'已拒绝候选，未保存。',interrupted:'写作阶段已停止。',failed:'候选准备失败，未保存。',incomplete:'候选未完成，请查看缺项。'})[run.preparationStage.phase] || '正在处理写作候选。'}</div>}
      {progress && <div data-testid="writing-progress" className="border-b border-white/10 px-3 py-2 text-[10px] text-gray-400">
        {progressPhaseLabel(confirmation ? 'waiting-approval' : progress.phase)} · {chapterLabel(progress.currentResourceRef)} · 已保存 {progress.totalSavedBodyCjk || 0} 字 · 本次 {progress.runNetBodyCjk || 0} 字
        {run && <span> · {Math.max(0, Math.floor((clock - progress.startedAtMs) / 1000))}s</span>}
        <div>最近保存：{progress.lastSavedAt ? new Date(progress.lastSavedAt).toLocaleTimeString() : '尚未保存'}</div>
      </div>}
      <div ref={scrollerRef} data-testid="chat-message-list" onScroll={event => { if (historyRef.current) scrollPositions.current.set(`${activeId}:${historyRef.current.currentNodeId || '$root'}`, event.currentTarget.scrollTop); }} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {!visible.length && !run && <div className="mx-auto mt-12 max-w-xs text-center text-xs leading-6 text-gray-500">在项目中可直接要求读取或修改资料。修改会展示差异；是否保存以宿主提交记录为准。</div>}
        {visible.map(message => <div data-testid={`codex-message-${message.role}`} data-message-id={message.id} key={message.id} className={`flex gap-2 ${message.role === 'user' ? 'justify-end' : ''}`}>
          {message.role === 'assistant' && <Bot size={15} className="mt-1 shrink-0 text-blue-300" />}
          <div className={`min-w-0 max-w-[90%] break-words rounded-2xl px-3 py-2 text-sm leading-6 ${message.role === 'user' ? 'bg-blue-600' : 'bg-white/[0.06]'}`}>
            {message.tree?.versions.length > 1 && <nav aria-label="消息版本" data-testid="chat-branch-nav" className="mb-1 flex items-center justify-end gap-2 text-xs">
              <button aria-label="上一个版本" title={run ? '请先停止本轮再切换' : '上一个版本'} disabled={treeBusy || message.tree.index <= 0} onClick={() => mutateHistory('selectBranch', message.tree.versions[message.tree.index - 1])} className="rounded p-1 disabled:opacity-30"><ChevronLeft size={16} /></button>
              <span>{message.tree.index + 1}/{message.tree.versions.length}</span>
              <button aria-label="下一个版本" title={run ? '请先停止本轮再切换' : '下一个版本'} disabled={treeBusy || message.tree.index >= message.tree.versions.length - 1} onClick={() => mutateHistory('selectBranch', message.tree.versions[message.tree.index + 1])} className="rounded p-1 disabled:opacity-30"><ChevronRight size={16} /></button>
            </nav>}
            {message.generatedBeforeEdit && <div className="mb-1 text-[10px] text-amber-200">此回复基于编辑前的对话生成</div>}
            {messageEdit?.id === message.id ? <div data-testid="chat-edit-dialog" className="min-w-48 space-y-2 max-sm:fixed max-sm:inset-x-2 max-sm:bottom-2 max-sm:z-40 max-sm:rounded-2xl max-sm:border max-sm:border-white/20 max-sm:bg-[#222] max-sm:p-4 max-sm:shadow-2xl">
              <div className="text-xs">{message.role === 'user' ? '编辑用户消息' : '编辑模型回复'}</div>
              <textarea aria-label="编辑消息内容" data-testid="chat-message-edit-input" autoFocus disabled={editBusy || preparing} value={messageEdit.text} onChange={e => changeMessageEdit({ ...messageEdit, text: e.target.value })} className="min-h-40 max-h-[55dvh] w-full resize-y rounded border border-white/20 bg-black/30 p-2 text-sm" />
              <div className="text-[10px] leading-5 text-gray-300">保存只修改文字，保留后续对话。{message.role === 'user' && '保存并发送会新建分支，保留原来的完整对话。'}</div>
              {messageEdit.revision !== historyView?.revision && <div data-testid="chat-edit-conflict" className="space-y-2 rounded border border-amber-400/40 p-2 text-xs text-amber-100">
                <div>对话已变化。请核对当前已保存文字，再更新编辑基线；你的草稿仍保留。</div>
                <details><summary>查看当前已保存文字</summary><pre className="max-h-32 overflow-auto whitespace-pre-wrap">{message.text}</pre></details>
                <button data-testid="chat-edit-rebase" disabled={!!run || editBusy || preparing} className="underline disabled:opacity-40" onClick={() => {
                  changeMessageEdit({ ...messageEdit, original: message.text || '', revision: historyView.revision }); setError('');
                }}>已核对，保留我的编辑并更新基线</button>
              </div>}
              {error && <div className="text-xs text-rose-200">{error}</div>}
              <div className="flex flex-wrap gap-3 text-xs"><button data-testid="chat-message-edit-save" disabled={editBusy || preparing || !messageEdit.text.trim()} onClick={saveMessageEdit}>{editBusy ? '保存中…' : '保存'}</button>
                {message.role === 'user' && <button data-testid="chat-message-edit-send" disabled={editBusy || preparing || !status.ready || !messageEdit.text.trim()} onClick={() => generateFrom(message, messageEdit.text)}>{preparing ? '发送中…' : '保存并发送'}</button>}
                <button disabled={editBusy || preparing} onClick={() => changeMessageEdit(null)}>取消</button></div>
            </div> : message.role === 'assistant' ? <>{message.execution?.resultOrigin==='host_commit_receipt'&&<div data-testid="host-commit-receipt" className="mb-1 text-xs text-emerald-300">保存回执</div>}<ChatMarkdown content={message.text || ''} /><RoleplayProgress execution={{...message.execution,runId:message.runtimeTaskRunId}} novelId={novelId} conversationId={activeId}/><ExecutionResult execution={message.execution} />
              <ToolRecordDetails items={message.toolCalls} className="mt-2 text-xs text-gray-400" />
            </> : <span className="whitespace-pre-wrap">{message.text}</span>}
            {messageEdit?.id !== message.id && <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-300">
              {message.edited && <span>已编辑</span>}
              {message.tree?.availableReplies?.length > 0 && <button aria-label="查看其他回复版本" disabled={treeBusy} onClick={() => mutateHistory('selectBranch', message.tree.availableReplies.at(-1))} className="py-1 underline disabled:opacity-40">其他回复（{message.tree.availableReplies.length}）</button>}
              {(message.role === 'user' || message.tree?.sourceUserId) && <button aria-label={message.role === 'assistant' ? '重新生成回复' : '从此生成回复'} title={run ? '请先停止本轮再生成' : '从此处创建新的回复版本'} disabled={treeBusy || !status.ready} onClick={() => generateFrom(message)} className="flex items-center gap-1 py-1 disabled:opacity-40"><RotateCcw size={12} />{message.role === 'assistant' ? '重新生成' : '从此生成'}</button>}
              {message.execution?.resultOrigin !== 'host_commit_receipt' && <button aria-label={message.role === 'assistant' ? '编辑模型回复' : '编辑用户消息'} title={run ? '请先停止本轮再编辑' : '编辑消息'} disabled={treeBusy} onClick={() => beginEdit(message)} className="flex items-center gap-1 py-1 disabled:opacity-40"><Pencil size={12} />编辑</button>}
              <button aria-label="复制消息" title="复制消息" onClick={async () => { try {
                if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(message.text || '');
                else { const el = document.createElement('textarea'); el.value = message.text || ''; document.body.append(el); el.select(); const copied = document.execCommand('copy'); el.remove(); if (!copied) throw new Error('复制失败，请手动选择文字'); }
              } catch (e) { setError(e.message); } }} className="p-1"><Copy size={12} /></button>
              {message.role === 'assistant' && <span className="relative"><button aria-label="更多回复操作" aria-expanded={menuId === message.id} disabled={treeBusy} onClick={() => setMenuId(menuId === message.id ? null : message.id)} className="p-1 disabled:opacity-40"><MoreHorizontal size={15} /></button>
                {menuId === message.id && <div className="absolute right-0 z-10 w-36 rounded border border-white/20 bg-[#262626] p-1 shadow-xl"><button data-testid="chat-delete-reply" onClick={() => { setMenuId(null); setDeleteTarget({ ...message, revision: historyRef.current?.revision }); }} className="flex w-full items-center gap-2 p-2 text-rose-200"><Trash2 size={12} />删除回复</button></div>}
              </span>}
            </div>}
          </div>
        </div>)}
        <ToolRecordDetails items={run?.items} className="rounded border border-white/10 p-2 text-xs text-gray-400" limit={8} />
        <RoleplayProgress execution={run} novelId={novelId} conversationId={activeId}/>
        {!confirmation && run?.candidateReview && <CandidateReview review={run.candidateReview} />}
        {run?.text && <div data-testid="codex-streaming-message" className="rounded-2xl bg-white/[0.06] p-3 text-sm"><ChatMarkdown content={run.text} /></div>}
        {run?.savedResources?.length > 0 && <ExecutionResult execution={run} />}
        {confirmation && <ConfirmationCard request={confirmation} onResolve={async (confirmationId, accept) => {
          try { await mana.codex.resolveConfirmation({ confirmationId, runId: run.runId, accept }); const state = await mana.codex.getRunState({ runId: run.runId }); if (activeRef.current === run.conversationId) setSnapshot(old => mergeRunState(old, state)); }
          catch (e) { if (activeRef.current === run.conversationId) setError(e.message); }
        }} />}
        {displayError && <div data-testid="codex-error" className="rounded border border-rose-500/25 bg-rose-500/10 p-2 text-xs text-rose-200">{displayError}{lastAttempt && !run && <button disabled={preparing || editBusy || !!messageEdit || !!deleteTarget} className="ml-2 underline disabled:opacity-40" onClick={() => send(true)}>查询状态并重试</button>}</div>}
        <div ref={endRef} />
      </div>
      <div className="shrink-0 border-t border-white/10 p-2">
        {messageEdit && !messages.some(message => message.id === messageEdit.id) && (historyView || !activeId) && <div className="mb-2 space-y-1 text-xs text-amber-200"><div>编辑中的消息已不在当前分支，草稿仍保留。可复制草稿后取消编辑。</div><textarea aria-label="保留的消息编辑草稿" readOnly value={messageEdit.text} className="w-full bg-black/30 p-2" /><button onClick={() => changeMessageEdit(null)}>取消编辑</button></div>}
        {!!historyView?.undoDeletes?.length && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-300"><span>已删除的回复可恢复</span><button data-testid="chat-undo-delete" disabled={treeBusy} className="underline disabled:opacity-40" onClick={() => mutateHistory('undoDelete', historyView.undoDeletes.at(-1).id)}>撤销最近删除</button></div>}
        {!run && !snapshot?.historyRequestEdited && ['incomplete', 'awaiting-review'].includes(snapshot?.taskResult?.goalStatus) && (!snapshot.editScope?.mode || snapshot.editScope.mode === 'unrestricted') && <button data-testid="continue-task" className="mb-2 text-xs text-amber-200 underline" onClick={() => changeDraft({ text: '继续未完成任务，保留已保存内容，只处理尚未完成的部分。', executionMode:snapshot.executionMode||'ordinary', continueFromRunId: snapshot.runId })}>继续未完成任务</button>}
        {draft.continueFromRunId && <div className="mb-2 flex justify-between gap-2 text-xs text-amber-200"><span>继续当前对话的未完成目标</span><button onClick={() => changeDraft({ text: draft.text })}>清除任务关联</button></div>}
        {draft.editScope && <div data-testid="chat-edit-scope" className="mb-2 flex items-center justify-between gap-2 text-xs text-amber-200"><span className="min-w-0 break-all">目标：{draft.editScope.resourceRef} · {draft.editScope.mode === 'insertion' ? '在光标插入' : '仅修改选区'} {draft.editScope.start}–{draft.editScope.end}</span><button className="shrink-0 whitespace-nowrap" onClick={() => changeDraft({ text: draft.text, executionMode:draft.executionMode })}>清除范围</button></div>}
        {!status.ready && <button onClick={onOpenModelSettings} className="mb-2 text-xs text-amber-200">配置模型连接</button>}
        <label className="mb-2 flex items-center gap-2 text-xs text-gray-300">写作模式<select data-testid="chat-writing-mode" aria-label="写作模式" disabled={!!run||preparing||!!draft.continueFromRunId} value={draft.executionMode||historyView?.executionMode||'ordinary'} onChange={async e=>{const mode=e.target.value;changeDraft({...draft,executionMode:mode});if(activeId)try{await mana.codex.setExecutionMode({conversationId:activeId,novelId,executionMode:mode});}catch(error){setError(error.message);}}} className="rounded border border-white/15 bg-[#262626] p-1"><option value="ordinary">标准写作</option><option value="roleplay">全局角色驱动</option><option value="auto_roleplay">自动角色驱动</option></select></label>
        <div className="flex items-end gap-2 rounded-xl border border-white/10 bg-black/20 p-2">
          <textarea data-testid="codex-input" value={draft.text} onChange={e => changeDraft({ ...draft, text: e.target.value })} onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            e.preventDefault();
            if (!e.repeat) send();
          }} rows={2} disabled={!status.ready} placeholder="随心输入" className="max-h-32 min-h-10 flex-1 resize-none bg-transparent text-sm outline-none" />
          {run ? <button aria-label="停止" onClick={async () => { try { await mana.codex.interrupt({ runId: run.runId }); } catch (e) { setError(e.message); } }} className="rounded bg-rose-600 p-2"><Square size={14} /></button>
            : <button aria-label="发送" disabled={treeBusy || !status.ready || !draft.text.trim()} onClick={() => send()} className="rounded bg-blue-600 p-2 disabled:opacity-30"><Send size={14} /></button>}
        </div>
      </div>
    </div>
    {deleteTarget && <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-3" onKeyDown={e => { if (e.key === 'Escape' && !editBusy) setDeleteTarget(null); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="chat-delete-title" data-testid="chat-delete-dialog" onKeyDown={event => {
        if (event.key !== 'Tab') return;
        const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
        if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === buttons.at(-1)) { event.preventDefault(); buttons[0]?.focus(); }
      }} className="w-full max-w-sm space-y-3 rounded-xl border border-white/20 bg-[#262626] p-4 text-sm shadow-xl">
        <div id="chat-delete-title" className="font-medium">选择删除范围</div>
        <p className="text-xs leading-6 text-gray-300">仅删除这条回复会保留后续对话；删除分支会同时删除后续消息。两种操作均可撤销，不会撤销已保存的小说内容。</p>
        {error && <div className="text-xs text-rose-200">{error}</div>}
        <button autoFocus data-testid="chat-delete-message-only" disabled={editBusy} onClick={() => mutateHistory('deleteReply', deleteTarget.id, 'message')} className="block w-full rounded border border-white/20 p-2 text-left disabled:opacity-40">仅删除这条回复（1 条）</button>
        <button data-testid="chat-delete-branch" disabled={editBusy} onClick={() => mutateHistory('deleteReply', deleteTarget.id, 'branch')} className="block w-full rounded border border-rose-400/40 p-2 text-left text-rose-200 disabled:opacity-40">删除此回复及后续分支（{deleteTarget.tree?.deleteCount || 1} 条）</button>
        <button disabled={editBusy} onClick={() => setDeleteTarget(null)} className="w-full p-2 text-xs">取消</button>
      </div>
    </div>}
  </div>;
}
