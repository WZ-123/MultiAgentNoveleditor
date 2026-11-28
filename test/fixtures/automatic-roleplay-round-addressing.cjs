'use strict';
const { prepareAutomatic } = require('../../src/main/codex-runtime/roleplaySession');

const assert = require('node:assert/strict');
const test = require('node:test');
const narrative = require('../../src/main/codex-runtime/narrativeState');
const creation = require('../../src/main/codex-runtime/roleplayCreation');

const character = { characterRef: 'character:a', name: '甲', handle: '人物1', selfFacts: [], subjectiveBaseline: [] };
const cast = [{ characterRef: character.characterRef, name: character.name }];
const common = {
  events: [], perceptions: [], rounds: [], participants: [], sources: [], outputs: {}, feedback: [],
  taskConstraints: { narrativePerspective: { mode: 'omniscient' } },
  context: { actors: [], sharedSources: [] },
  plotPlan: [], plotProgress: [],
};

async function completedParent(protocolVersion) {
  const parent = {
    ...structuredClone(common),
    protocolVersion,
    automaticProtocolVersion: protocolVersion === 7 ? 5 : 4,
    id: 'parent',
    chapterMode: 'auto_roleplay',
    chapterResourceRef: 'chapter:chapter-001.md',
    requestText: '初场告别。后场敲门。',
    round: 0,
    automaticPlan: { interactions: ['初场告别。', '后场敲门。'].map((text, index) => ({
      id: 'scene-' + (index + 1),
      participantRefs: ['character:a', 'character:b'],
      scopeStartQuote: text, scopeEndQuote: text, requestQuote: text, constraintQuotes: [],
      entryState: '到场', exitCondition: '说完', interactionReason: '双方需要回应',
    })) },
    theatres: [],
    passageParts: Array.from({ length: 3 }, (_, index) => ({ id: 'standard-' + index, kind: 'standard', index, content: '' })),
  };
  if (protocolVersion === 7) parent.narrativeState = narrative.create(parent);
  let seed = parent.narrativeState;
  for (const [index, scene] of parent.automaticPlan.interactions.entries()) {
    const number = index + 1;
    const step = { id: 'step-' + number, kind: 'act', text: scene.requestQuote };
    const proposal = { proposalId: 'proposal-' + number, steps: [step], mentalChanges: [] };
    const event = {
      id: 'event-' + number, round: 1, origin: 'action', description: scene.requestQuote, occurred: true,
      actorRef: character.characterRef, sourceStepId: step.id, sourceProposalId: proposal.proposalId,
    };
    const perception = {
      id: 'perception-' + number, round: 1, eventId: event.id, recipient: character.characterRef,
      channel: 'body', description: scene.requestQuote,
    };
    const child = {
      ...structuredClone(common),
      protocolVersion, id: scene.id, status: 'fragment_ready', round: 1,
      participants: [character], events: [event], perceptions: [perception],
      rounds: [{ number: 1, resolved: true, proposals: { [character.characterRef]: proposal } }],
      fragment: { content: '', deferred: protocolVersion === 7 },
    };
    if (protocolVersion === 7) {
      child.narrativeSeed = structuredClone(seed);
      child.narrativeState = narrative.create(child, seed);
      const candidate = narrative.prepare(child, {
        key: 'resolve:1', round: 1,
        batch: { events: [event], perceptions: [perception] },
        proposals: child.rounds[0].proposals,
      });
      child.narrativeState = narrative.project(child, candidate);
      seed = child.narrativeState;
    }
    parent.theatres.push({ id: scene.id, status: 'fragment_ready', session: child });
  }
  await prepareAutomatic({
    s: parent, run: { items: [], taskConstraints: {} }, controller: new AbortController(),
    live() {}, async checkpoint() {},
    service: { async runOneShot() { assert.fail('accepted scenes should not invoke a model'); } },
    async executeTheatre() { assert.fail('accepted scenes should not run again'); },
  });
  assert.equal(parent.automaticPrepared, true);
  assert.equal(parent.round, 2);
  return parent;
}

function read(parent, { kind = 'all', round = 0, eventIds = [] } = {}) {
  const snap = creation.snapshot(parent, cast);
  return creation.readRecorder(parent, snap, { binding: snap.binding, cursor: 0, kind, round, eventIds, characterRef: '' });
}

test('protocol 7 aligns events, receipts and choices across child-local round numbers', async () => {
  const parent = await completedParent(7);
  assert.deepEqual(parent.rounds.map(round => round.number), [1, 2]);
  assert.deepEqual(parent.narrativeState.journal.map(entry => entry.round), [1, 1]);
  assert.deepEqual(parent.events.map(event => [event.id, event.round]), [['event-1', 1], ['event-2', 2]]);
  assert.equal(parent.theatres[1].session.narrativeState.journal[1].batch.events[0].round, 1);
  assert.deepEqual(parent.perceptions.map(perception => [perception.id, perception.round]), [['perception-1', 1], ['perception-2', 2]]);
  assert.deepEqual(read(parent, { kind: 'choices', round: 2 }).choices[0].proposals['character:a'].steps.map(step => step.id), ['step-2']);

  const byId = read(parent, { eventIds: ['event-2'] });
  assert.deepEqual(byId.records.map(event => event.id), ['event-2']);
  assert.equal(byId.records[0].perceptions[0].id, 'perception-2');
  assert.equal(byId.choices[0].number, 2);
  assert.deepEqual(read(parent, { round: 2 }).records.map(event => event.id), ['event-2']);
  assert.deepEqual(read(parent, { round: 2, eventIds: ['event-2'] }).records.map(event => event.id), ['event-2']);
  assert.deepEqual(read(parent, { round: 2, eventIds: ['event-1'] }).records, []);
  assert.deepEqual(read(parent, { round: 1 }).records.map(event => event.id), ['event-1']);
  const legacyProjection = { ...parent, events: parent.events.map(event => ({ ...event, round: 1 })) };
  assert.deepEqual(read(legacyProjection, { round: 2 }).records.map(event => event.id), ['event-2']);
  assert.equal(legacyProjection.events[1].round, 1, 'read compatibility must not mutate a stored checkpoint');
});

test('legacy automatic projection still aligns second-scene event, perception and choice at round 2', async () => {
  const parent = await completedParent(6);
  const page = read(parent, { round: 2 });
  assert.deepEqual(page.records.map(event => event.id), ['scene-2:event-2']);
  assert.equal(page.records[0].perceptions[0].id, 'scene-2:perception-2');
  assert.equal(page.choices[0].number, 2);
});
