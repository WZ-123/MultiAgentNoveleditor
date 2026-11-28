'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const dependencies = require('../src/main/codex-runtime/roleplayDependencies');
function fixture() { return { participants: ['a', 'b', 'c'].map((characterRef, i) => ({ characterRef, handle: `人物${i + 1}` })), narrativeState: { journal: [] }, rounds: [] }; }
function add(s, ref, round, { kind = 'speak', target = '人物2', text = '请把信送去。', heard = ['b'], awaitFeedback = true, occurred = true, decision = null } = {}) {
  const id = `step-${s.narrativeState.journal.length}`, eventId = `event-${id}`, step = { id, kind, target, text, awaitFeedback };
  const entry = { round, proposals: { [ref]: { steps: [step], ...(decision ? { decision } : {}) } }, batch: { events: [{ id: eventId, sourceStepId: id, actorRef: ref, origin: kind === 'speak' ? 'speech' : kind, occurred, description: text, round }], perceptions: heard.map(recipient => ({ eventId, recipient, channel: kind === 'speak' ? 'hearing' : 'sight', description: text, round })) } };
  s.narrativeState.journal.push(entry); return entry;
}
test('a delivered question supplements its sole responder and preserves the waiting actor choice', () => {
  const s = fixture(); add(s, 'a', 1); const before = structuredClone(s);
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a', 'b']);
  assert.deepEqual(dependencies.validateSchedule(s, ['a']).missingResponders, ['b']);
  assert.equal(dependencies.validateSchedule(s, ['a']).waitingSelections[0].mayChangeChoice, true);
  assert.deepEqual(s, before);
});
test('unaccepted, failed, unheard or ambiguously addressed proposals do not summon people', () => {
  for (const options of [{ occurred: false }, { heard: [] }, { target: '', heard: ['b', 'c'] }]) {
    const s = fixture(); add(s, 'a', 1, options); s.rounds.push({ proposals: { c: { steps: [{ awaitFeedback: true, target: '人物2' }] } } });
    assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a']);
  }
});
test('same frozen batch action is not an opportunity to answer its newly delivered question', () => {
  const s = fixture(), entry = add(s, 'a', 1); entry.proposals.b = { steps: [] };
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a', 'b']);
  add(s, 'b', 2, { awaitFeedback: false, target: '人物1', heard: ['a'], text: '我不接这差事。' });
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a']);
  assert.equal(dependencies.project(s)[0].status, 'delivered_evidence_requires_interpretation');
});
test('stall pause grants a same-batch question recipient one new-input turn, never a second grace in the same stalled span', () => {
  const runtime = require('../src/main/codex-runtime/narrativeRuntime'), s = fixture();
  Object.assign(s, { protocolVersion: 7, agencyVersion: 1, round: 4 });
  s.rounds = [{ number: 4, resolved: true, pacingAssessment: { material: false, status: 'stalled' } }];
  const entry = add(s, 'a', 4);
  entry.proposals.b = { steps: [{ id: 'b-old-input-step', kind: 'act', target: '', text: '收起先前读过的信。', awaitFeedback: false }] };
  entry.batch.events.push({ id: 'b-old-input-event', actorRef: 'b', sourceStepId: 'b-old-input-step', occurred: true, origin: 'action', description: '收好旧信。', round: 4 });
  entry.batch.perceptions.push({ eventId: 'b-old-input-event', recipient: 'b', channel: 'body', description: '信已收好。', round: 4 });
  assert.deepEqual(runtime.responseContinuation(s), ['b']);
  s.rounds.at(-1).responseGrace = { recipients: ['b'] };
  assert.deepEqual(runtime.responseContinuation(s), []);
});
test('a promise remains evidence, not programmatically completed work', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'b', 2, { awaitFeedback: false, target: '人物1', heard: ['a'], text: '我先问问。' });
  const d = dependencies.project(s)[0]; assert.equal(d.replyEvidence[0].description, '我先问问。');
  assert.equal(d.status, 'delivered_evidence_requires_interpretation'); assert.equal(d.responseNeeded, false);
  assert.equal(Object.hasOwn(d, 'completed'), false);
});
test('the dependency chain exposes the unanswered tail instead of merely rotating waiters', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'b', 2, { target: '人物3', heard: ['c'], text: '能否由你送信？' });
  const c = dependencies.context(s); assert.deepEqual(c.chains[0].owners, ['a', 'b']); assert.equal(c.chains[0].terminal, 'c');
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a', 'c']);
});
test('a waiting cycle is described without forcing a decision or labelling silence useless', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'b', 2, { target: '人物1', heard: ['a'] });
  const c = dependencies.context(s); assert.deepEqual(c.chains[0].cycle, ['a', 'b']); assert.equal(c.requiresRecovery, false);
  assert.equal(dependencies.validateSchedule(s, ['a']).valid, true);
});
test('an accepted independent withdrawal supersedes an earlier dependency', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'a', 2, { kind: 'act', target: '', heard: ['a'], awaitFeedback: false, text: '决定不再托信，转身离开。', decision: { kind: 'withdraw', dependency: { kind: 'none', stepIndex: -1, target: '', condition: '' } } });
  assert.deepEqual(dependencies.project(s), []); assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a']);
});
test('new structured dependency names an external condition without inventing a person or denying chosen wait', () => {
  const s = fixture(); add(s, 'a', 1, { kind: 'wait', target: '', heard: ['a'], text: '留下陪她默坐。', decision: { kind: 'wait', stake: '私密的牵挂', dependency: { kind: 'chosen_wait', stepIndex: 0, target: '', condition: '给她从哭泣中缓过来的时间。' } } });
  const c = dependencies.context(s); assert.equal(c.dependencies[0].kind, 'chosen_wait'); assert.equal(c.dependencies[0].targetRef, null);
  assert.equal(JSON.stringify(c).includes('私密的牵挂'), false); assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a']);
});
test('external time and result deliveries are visible to the director without being fabricated as answers', () => {
  const s = fixture(); add(s, 'a', 1); const e = add(s, 'c', 2, { kind: 'act', heard: ['a'], awaitFeedback: false, text: '钟响，约定时刻已过。' });
  delete e.proposals.c; delete e.batch.events[0].actorRef;
  const d = dependencies.project(s)[0]; assert.equal(d.newPerceptions[0].description, '钟响，约定时刻已过。'); assert.deepEqual(d.replyEvidence, []);
});
test('legacy waits retain previous real requests as navigation without guessing a missing target', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'a', 2, { kind: 'wait', target: '', heard: ['a'], text: '候着回信。' });
  const d = dependencies.project(s)[0]; assert.equal(d.targetRef, null); assert.equal(d.priorRequests[0].targetRef, 'b');
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a']);
});
test('a legacy departure awaiting adjudication is not resurrected after the departure was accepted', () => {
  const s = fixture(); add(s, 'a', 1); add(s, 'a', 2, { kind: 'act', target: '', heard: ['b'], text: '转身走开。' });
  assert.deepEqual(dependencies.project(s), []); assert.deepEqual(dependencies.completeResponseSchedule(s, ['c']), ['c']);
});
test('a delayed perception starts the response opportunity only when the target actually learns the question', () => {
  const s = fixture(), question = add(s, 'a', 1, { heard: [] });
  add(s, 'b', 2, { awaitFeedback: false, target: '', heard: [], text: '处理别的事情。' });
  s.narrativeState.journal.push({ round: 3, proposals: {}, batch: { events: [], perceptions: [{ eventId: question.batch.events[0].id, recipient: 'b', channel: 'hearing', description: '终于听清刚才的问话。' }] } });
  assert.deepEqual(dependencies.completeResponseSchedule(s, ['a']), ['a', 'b']);
});
test('preparation instructions stay frozen off for old sessions and never reach an actor', () => {
  assert.equal(dependencies.instructionSuffix({}, 'director_prepare'), '');
  assert.equal(dependencies.instructionSuffix({ agencyVersion: 1 }, 'actor'), '');
  assert.match(dependencies.instructionSuffix({ agencyVersion: 1 }, 'director_prepare'), /未结行动交接/);
  assert.equal(Object.hasOwn(dependencies.context(fixture()), 'instructions'), false);
});
test('a declared external action receives its own success or failure, while questions need no invented answer', () => {
  const s = { agencyVersion: 1 }, proposals = { a: { decision: { dependency: { kind: 'external_result', stepIndex: 0 } }, steps: [{ id: 'a-step', kind: 'act' }] } };
  for (const occurred of [true, false]) {
    assert.throws(() => dependencies.validateOutcomeReceipts(s, proposals, [{ stepId: 'a-step', occurred, perceptions: [] }]), { code: 'roleplay_dependency_receipt_missing' });
    assert.doesNotThrow(() => dependencies.validateOutcomeReceipts(s, proposals, [{ stepId: 'a-step', occurred, perceptions: [{ recipient: 'a', description: occurred ? '摸到并收起钥匙。' : '门锁着，未能进入。' }] }]));
  }
  assert.doesNotThrow(() => dependencies.validateOutcomeReceipts(s, proposals, [{ stepId: 'a-step', occurred: false, perceptions: [{ recipient: 'a', description: '走了几步仍未见出口，不知道为何受阻。' }] }]));
  proposals.a.steps[0].kind = 'speak'; assert.doesNotThrow(() => dependencies.validateOutcomeReceipts(s, proposals, [{ stepId: 'a-step', perceptions: [] }]));
  proposals.a.steps[0].kind = 'act'; assert.doesNotThrow(() => dependencies.validateOutcomeReceipts({}, proposals, [{ stepId: 'a-step', perceptions: [] }]));
});

test('a newly delivered message lets an actor respond without another director preparation',()=>{
 const s={protocolVersion:7,agencyVersion:2,participants:[{characterRef:'a',handle:'人物1'},{characterRef:'b',handle:'人物2'}],narrativeState:{journal:[{round:1,proposals:{a:{proposalId:'p',steps:[{id:'s',kind:'speak',text:'有人回来么？',target:'',awaitFeedback:true}]}},batch:{events:[{id:'e',occurred:true,actorRef:'a',sourceStepId:'s',origin:'speech'}],perceptions:[]}}, {round:2,proposals:{b:{proposalId:'answer',steps:[]}},batch:{events:[{id:'answer-event',occurred:true,actorRef:'b',origin:'speech'}],perceptions:[{eventId:'answer-event',recipient:'a',channel:'hearing',description:'我回来了，事情没办成。'}]}}]}};
 const runtime=require('../src/main/codex-runtime/narrativeRuntime');assert.equal(runtime.requiresPreparation(s,['a']),false);
 s.narrativeState.journal.pop();assert.equal(runtime.requiresPreparation(s,['a']),true);
});
