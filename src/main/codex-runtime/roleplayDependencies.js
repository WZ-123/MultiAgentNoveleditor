'use strict';

// A director-only projection of accepted actions. It records opportunities and
// deliveries, never infers that a reply fulfilled a request or creates knowledge.
const instructions = `\n【未结行动交接】dependencyContext只来自已经接受的行动与见闻；它记录谁在等什么、真实交付及已经尝试的办法，不是人物共享知识。先查看未结依赖和链尾，再决定调度。已经收到回话不等于事务办妥；没有接收者或外部结果时，先建立合法可行动条件或让本人独立选择改意、拒绝、结束尝试。重新调度须说明当前要取得的具体答复/外部结果，或如何给本人改变办法的机会，不能仅换一个同样等待的人。不得替人物决定或编造递送成功。chosen_wait可以有情绪、关系或策略作用；依赖记录本身不判定停留无效。只在真实问话已送达且对方还没有后续独立行动机会时，宿主补调该接收者。人物声明external_result并尝试的act步骤，裁定须把本人实际可感知的成功、失败或仍未取得结果投递给本人；不能只改变世界却让执行者继续等旧结果。提问等待他人答复不要求在同轮生成回答。`;

const unique = values => [...new Set(values)];
function index(s) {
  const journal = s.narrativeState?.journal || [];
  const participants = new Map((s.participants || []).flatMap(p => [[p.characterRef, p.characterRef], [p.handle, p.characterRef]]));
  const events = new Map(), stepEvents = new Map(), deliveries = new Map(), turns = new Map();
  journal.forEach((entry, position) => {
    for (const event of entry.batch?.events || []) if (event.occurred === true) {
      const accepted = { ...event, position }; events.set(event.id, accepted);
      if (event.sourceStepId) { const items = stepEvents.get(event.sourceStepId) || []; items.push(accepted); stepEvents.set(event.sourceStepId, items); }
    }
    for (const perception of entry.batch?.perceptions || []) {
      const items = deliveries.get(perception.eventId) || [];
      items.push({ ...perception, position }); deliveries.set(perception.eventId, items);
    }
    for (const [ref, proposal] of Object.entries(entry.proposals || {})) {
      const items = turns.get(ref) || [];
      items.push({ proposal, position, round: entry.round }); turns.set(ref, items);
    }
  });
  return { journal, participants, events, stepEvents, deliveries, turns };
}
function occurredSteps(data, ref, turn) {
  return (turn.proposal.steps || []).map((step, stepIndex) => ({ step, stepIndex, events: (data.stepEvents.get(step.id) || []).filter(e => e.actorRef === ref && e.position === turn.position) })).filter(item => item.events.length);
}
function targetOf(data, ref, step, events, decision) {
  const explicit = step.target || decision?.dependency?.target;
  if (explicit) return data.participants.get(explicit) === ref ? null : data.participants.get(explicit) || null;
  if (step.kind !== 'speak') return null;
  const heard = unique(events.flatMap(event => (data.deliveries.get(event.id) || []).filter(p => p.channel === 'hearing' && p.recipient !== ref && data.participants.has(p.recipient)).map(p => p.recipient)));
  return heard.length === 1 ? heard[0] : null;
}
function requestsFrom(data, ref, turn) {
  return occurredSteps(data, ref, turn).filter(({ step }) => step.kind === 'speak' && step.awaitFeedback).map(({ step, events }) => {
    const targetRef = targetOf(data, ref, step, events, turn.proposal.decision);
    const heard = events.flatMap(event => (data.deliveries.get(event.id) || []).filter(p => p.channel === 'hearing' && p.recipient === targetRef));
    return { targetRef, condition: step.text, sourceEventIds: events.map(e => e.id), delivered: heard.length > 0, deliveredAt: heard.length ? Math.max(...heard.map(p => p.position)) : null, round: turn.round };
  });
}
function project(s) {
  const data = index(s), dependencies = [];
  for (const [ownerRef, turns] of data.turns) {
    const latest = turns.at(-1), decision = latest.proposal.decision;
    const waiting = occurredSteps(data, ownerRef, latest).filter(({ step }) => step.awaitFeedback).at(-1);
    if (!waiting) continue;
    const { step, stepIndex, events } = waiting;
    const declared = decision?.dependency?.stepIndex === stepIndex ? decision.dependency : null;
    // Older proposals used awaitFeedback on movement/handling to await the
    // director's adjudication. That adjudication is already in this journal;
    // it must not resurrect a departed actor as an unresolved external wait.
    if (!declared && step.kind === 'act') continue;
    const targetRef = targetOf(data, ownerRef, step, events, declared ? decision : null);
    const priorRequests = turns.flatMap(turn => requestsFrom(data, ownerRef, turn)).filter(r => r.targetRef);
    const currentRequest = step.kind === 'speak' ? requestsFrom(data, ownerRef, latest).find(r => r.sourceEventIds.some(id => events.some(e => e.id === id))) : priorRequests.findLast(r => r.targetRef === targetRef);
    // A turn in the same frozen batch cannot respond to that batch's new input.
    const after = currentRequest?.deliveredAt ?? latest.position;
    const counterpartTurns = targetRef ? (data.turns.get(targetRef) || []).filter(t => t.position > after) : [];
    const replies = targetRef ? [...data.events.values()].filter(e => e.actorRef === targetRef && e.position > after).flatMap(e => (data.deliveries.get(e.id) || []).filter(p => p.recipient === ownerRef).map(p => ({ eventId: e.id, round: e.round, channel: p.channel, description: p.description, eventDescription: e.description }))) : [];
    const fresh = [...data.events.values()].filter(e => e.position > latest.position && e.actorRef !== ownerRef).flatMap(e => (data.deliveries.get(e.id) || []).filter(p => p.recipient === ownerRef).map(p => ({ eventId: e.id, round: e.round, description: p.description })));
    const responseNeeded = Boolean(targetRef && currentRequest?.delivered && !counterpartTurns.length && (!declared || declared.kind === 'other_response'));
    dependencies.push({
      id: `dependency:${step.id}`, ownerRef, targetRef, sinceRound: latest.round,
      kind: declared?.kind || (step.kind === 'speak' ? 'other_response' : 'unclassified_wait'),
      condition: declared?.condition || step.text, sourceEventIds: events.map(e => e.id),
      status: replies.length ? 'delivered_evidence_requires_interpretation' : responseNeeded ? 'awaiting_counterpart_turn' : targetRef ? 'result_not_established' : 'external_condition_unbound',
      responseNeeded, counterpartTurns: counterpartTurns.map(t => t.round), replyEvidence: replies.slice(-3), newPerceptions: fresh.slice(-3),
      priorRequests: priorRequests.slice(-3).map(({ deliveredAt, ...request }) => request),
      recentAttempts: turns.slice(-3).map(t => ({ round: t.round, decision: t.proposal.decision ? { kind: t.proposal.decision.kind, dependency: t.proposal.decision.dependency } : null, steps: occurredSteps(data, ownerRef, t).map(({ step }) => ({ kind: step.kind, target: step.target, text: step.text, awaitFeedback: step.awaitFeedback })) }))
    });
  }
  return dependencies;
}
function chainsOf(dependencies) {
  const byOwner = new Map(dependencies.map(d => [d.ownerRef, d])), seen = new Set(), result = [];
  for (const first of dependencies) {
    const path = [], positions = new Map(); let current = first;
    while (current && !positions.has(current.ownerRef)) { positions.set(current.ownerRef, path.length); path.push(current); current = byOwner.get(current.targetRef); }
    if (path.length < 2) continue;
    const cycle = current ? path.slice(positions.get(current.ownerRef)).map(d => d.ownerRef) : [];
    const key = cycle.length ? 'cycle:' + [...cycle].sort().join('|') : path.map(d => d.id).join('|');
    if (seen.has(key)) continue; seen.add(key);
    result.push({ owners: path.map(d => d.ownerRef), dependencyIds: path.map(d => d.id), terminal: path.at(-1).targetRef || null, cycle, interpretation: '行动者声明的等待关系；回话、承诺和实际办妥须分别判断，不据此强迫任何人答应或继续。' });
  }
  return result;
}
function context(s) {
  const dependencies = project(s);
  const history = (s.rounds || []).filter(r => r.resolved).slice(-6).map(r => ({ round: r.number, active: r.active, decision: r.directorDecision, pacing: r.pacingAssessment }));
  return { version: 1, dependencies, chains: chainsOf(dependencies), schedulingHistory: history, requiresRecovery: Boolean(s.forcePrepareOnNextRound || s.pacing?.forcePrepare) };
}
function completeResponseSchedule(s, selected) {
  return unique([...selected, ...project(s).filter(d => d.responseNeeded).map(d => d.targetRef)]);
}
function validateSchedule(s, selected) {
  const dependencies = project(s), selectedRefs = new Set(selected);
  return {
    // This is deliberately advisory: the waiting actor may change their mind.
    valid: true,
    missingResponders: unique(dependencies.filter(d => d.responseNeeded && !selectedRefs.has(d.targetRef)).map(d => d.targetRef)),
    waitingSelections: dependencies.filter(d => selectedRefs.has(d.ownerRef)).map(d => ({ dependencyId: d.id, ownerRef: d.ownerRef, status: d.status, newPerceptions: d.newPerceptions, mayChangeChoice: true })),
    requiresRecovery: Boolean(s.forcePrepareOnNextRound || s.pacing?.forcePrepare)
  };
}
function instructionSuffix(s, identity) {
  return s.agencyVersion === 1 && ['director_prepare', 'director_resolve', 'resolution_review'].includes(identity) ? instructions : '';
}
function validateOutcomeReceipts(s, proposals, outcomes) {
  if(s.agencyVersion===2){
    for(const [ref,proposal]of Object.entries(proposals||{}))for(const step of proposal.steps||[]){
      const outcome=outcomes.find(o=>o.stepId===step.id);if(!outcome)continue;
      const unheard=step.kind==='speak'&&step.awaitFeedback&&!outcome.perceptions?.some(p=>p.recipient!==ref&&p.channel==='hearing');
      if((step.kind==='act'||unheard)&&!outcome.perceptions?.some(p=>p.recipient===ref&&p.description?.trim()))throw require('./contracts').contractError('裁定缺少行动者本人可感知的结果。','roleplay_dependency_receipt_missing',{characterRef:ref,stepId:step.id});
    }
    return;
  }
  if (s.agencyVersion !== 1) return;
  for (const [ref, proposal] of Object.entries(proposals || {})) {
    const dependency = proposal.decision?.dependency;
    if (dependency?.kind !== 'external_result') continue;
    const step = proposal.steps?.[dependency.stepIndex];
    if (step?.kind !== 'act') continue;
    const outcome = outcomes.find(o => o.stepId === step.id);
    if (outcome && !outcome.perceptions?.some(p => p.recipient === ref && typeof p.description === 'string' && p.description.trim())) {
      throw require('./contracts').contractError('外部行动裁定缺少执行者本人可感知的结果；须投递实际成功、失败或仍未取得结果，不预写下一选择。', 'roleplay_dependency_receipt_missing', { characterRef: ref, stepId: step.id });
    }
  }
}

module.exports = { instructions, instructionSuffix, context, project, completeResponseSchedule, validateSchedule, validateOutcomeReceipts };
