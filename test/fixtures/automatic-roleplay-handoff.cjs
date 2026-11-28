'use strict';
const { prepareAutomatic } = require('../../src/main/codex-runtime/roleplaySession');

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const automatic = require('../../src/main/codex-runtime/automaticRoleplay');
const narrative = require('../../src/main/codex-runtime/narrativeState');

function fixture({ afterLast = false } = {}) {
  const scene = {
    id: 'talk',
    participantRefs: ['character:a', 'character:b'],
    requestQuote: '甲乙说话',
    scopeStartQuote: '甲乙说话',
    scopeEndQuote: '甲乙说话',
    constraintQuotes: [],
    interactionReason: '交谈',
    entryState: '见面',
    exitCondition: '说完',
  };
  const sessionFields = {
    protocolVersion: 7,
    participants: [],
    events: [],
    perceptions: [],
    rounds: [],
    context: { actors: [], sharedSources: [] },
    sources: [],
    taskConstraints: { narrativePerspective: { mode: 'omniscient' } },
    outputs: {},
    feedback: [],
    plotPlan: [],
    plotProgress: [],
  };
  const parent = {
    ...structuredClone(sessionFields),
    automaticProtocolVersion: 5,
    id: 'parent',
    round: 0,
    requestText: '甲乙说话',
    chapterResourceRef: 'chapter:chapter-001.md',
    automaticPlan: {
      interactions: [scene],
      boundaryNarration: { beforeFirst: false, afterLast },
    },
    theatres: [],
    passageParts: [],
  };
  parent.narrativeState = narrative.create(parent);
  const event = {
    id: 'accepted',
    round: 1,
    occurred: true,
    origin: 'environment',
    description: '门把转动了',
    basis: '可见',
    sourceEventIds: [],
    recipients: [],
  };
  const child = {
    ...structuredClone(sessionFields),
    id: 'child',
    ownerRunId: 'parent:theatre:talk',
    round: 1,
    events: [event],
    rounds: [{ number: 1, resolved: true, proposals: {} }],
    status: 'running',
    participants: [{ characterRef: 'character:a', name: '甲', selfFacts: [], subjectiveBaseline: [] }],
  };
  child.narrativeState = narrative.create(child, parent.narrativeState);
  const candidate = narrative.prepare(child, {
    key: 'resolve:1',
    round: 1,
    batch: { events: [event], perceptions: [] },
  });
  child.narrativeState = narrative.project(child, candidate);
  parent.theatres.push({ id: 'talk', status: 'running', session: child });
  return {
    s: parent,
    run: { taskConstraints: {}, items: [] },
    controller: new AbortController(),
    service: { async runOneShot() { assert.fail('unexpected model call'); } },
    live() {},
    async checkpoint() {},
    async executeTheatre(_host, _run, session) {
      session.status = 'fragment_ready';
      session.fragment = { content: '', deferred: true };
    },
  };
}

function checkAcceptedParent(parent) {
  assert.equal(parent.automaticPrepared, true);
  assert.equal(parent.round, 1);
  assert.deepEqual(parent.events.map(event => event.id), ['accepted']);
  assert.equal(parent.narrativeState.journal.length, 1);
  assert.equal(parent.passageParts.filter(part => part.kind === 'theatre').length, 1);
  const sequence = automatic.writerSequence(parent, { chronology: ['accepted'] });
  assert.deepEqual(sequence.find(part => part.kind === 'theatre').eventIds, ['accepted']);
}

test('resume promotes the durable child exactly once on either side of the parent checkpoint', async () => {
  for (const boundary of ['child', 'legacy-ready-marker', 'parent']) {
    const options = fixture();
    let persisted;
    await assert.rejects(prepareAutomatic({
      ...options,
      async executeTheatre(host, run, child) {
        await options.executeTheatre(host, run, child);
        if (boundary === 'legacy-ready-marker') options.s.theatres[0].status = 'fragment_ready';
        if (boundary !== 'parent') await host._checkpointRun();
      },
      async checkpoint() {
        const item = options.s.theatres[0];
        if (item.session.status === 'fragment_ready') {
          persisted = structuredClone(options.s);
          throw Error('simulated process termination immediately after checkpoint');
        }
      },
    }), /simulated process termination/u);
    assert.equal(persisted.theatres[0].session.narrativeState.journal.length, 1);
    const accepted = boundary === 'parent';
    assert.equal(persisted.narrativeState.journal.length, accepted ? 1 : 0);
    assert.equal(persisted.passageParts.filter(part => part.kind === 'theatre').length, accepted ? 1 : 0);

    await prepareAutomatic({
      ...options,
      s: persisted,
      async executeTheatre() { assert.fail('a completed child should not execute again'); },
    });
    checkAcceptedParent(persisted);
  }
});

test('resume repairs a legacy fragment whose parent projection was never merged', async () => {
  const options = fixture();
  const originalExecute = options.executeTheatre;
  await originalExecute(null, null, options.s.theatres[0].session);
  options.s.theatres[0].status = 'fragment_ready';
  options.s.passageParts = [
    { id: 'standard-first', kind: 'standard', index: 0, content: '' },
    { id: 'theatre-existing', kind: 'theatre', index: 0, sceneId: 'talk', content: '' },
  ];
  options.executeTheatre = async () => assert.fail('a completed child should not execute again');
  await prepareAutomatic(options);
  checkAcceptedParent(options.s);
  assert.equal(options.s.passageParts.find(part => part.kind === 'theatre').id, 'theatre-existing');
});

test('standard passage publishes the preceding actor’s receipt using accepted event evidence', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-auto-handoff-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = temp;
  const store = require('../../src/main/store/roleplaySessions');
  try {
    const options = fixture({ afterLast: true });
    Object.assign(options.s, { novelId: 'novel', generation: 1, revision: 0, calls: [] });
    options.checkpoint = async () => { options.s.revision++; await store.save(options.s); };
    options.service._emitEvent = () => {};
    options.service._checkpointRun = async () => {};
    options.service.runOneShot = async call => {
      if (call.purpose === 'roleplay_resolution_review') {
        const { candidate, proposedActorViews } = JSON.parse(call.text);
        assert.deepEqual(candidate.batch.events[0].sourceEventIds, ['accepted']);
        assert.equal(proposedActorViews[0].characterRef, 'character:a');
        return { text: JSON.stringify({ decision: 'ready', feedback: '', issues: [] }) };
      }
      assert.equal(call.purpose, 'automatic_standard_part');
      assert(options.s.narrativeState.actors['character:a']);
      assert.deepEqual(options.s.participants.map(person => person.characterRef), ['character:a']);
      assert.deepEqual(call.outputSchema.properties.events.items.properties.sourceEventIds.items.enum, ['accepted']);
      const input = JSON.parse(call.text);
      const response = { text: JSON.stringify({
        scope: input.activeScope,
        appendText: '甲走入院中。',
        stateChanges: [],
        events: [{
          description: '甲走入院中。',
          quote: '甲走入院中。',
          basis: '门把已转动，随后进入院中',
          sourceEventIds: ['accepted'],
          perceptions: [{ recipient: 'character:a', channel: 'body', description: '我走入院中。', speechExcerpt: '' }],
        }],
        readRequest: { resourceRefs: [], cursor: 0 },
      }) };
      assert.equal(await call.identityDialogue(response), null);
      return response;
    };
    await prepareAutomatic(options);
    const actual = await store.get(options.s.id);
    assert.equal(actual.automaticPrepared, true);
    assert.equal(actual.narrativeState.journal.length, 2);
    assert.equal(actual.events[1].description, '甲走入院中。');
    assert.equal(actual.perceptions[0].recipient, 'character:a');
    assert.equal(actual.narrativeState.actors['character:a'].perceptions[0].description, '我走入院中。');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('a previously prepared incomplete draft is blocked and a continuation writes from the recovered record', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-auto-old-candidate-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = temp;
  try {
    const roleplay = require('../../src/main/codex-runtime/roleplaySession');
    const store = require('../../src/main/store/roleplaySessions');
    const runs = require('../../src/main/store/chatRuns');
    const history = require('../../src/main/store/chatHistory');
    const plots = require('../../src/main/codex-runtime/plotRequirements');
    const data = require('../../src/main/store/novelData');
    const entry = await require('../../src/main/store/novels').createNovel({ title: '旧候选恢复测试', dir: path.join(temp, 'novel') });
    await data.writeCharacter(entry.dir, { id: 'a', name: '甲' });
    const chapter = 'chapter:chapter-001.md';
    await data.writeChapterWithMeta(entry.dir, 'chapter-001.md', '正式版本。\n', {}, { baseContent: '' });
    const thread = await history.createThread({ novelId: entry.id, title: '恢复测试' });
    await history.appendMessage(thread.id, { id: 'user', role: 'user', content: '甲乙说话' });
    await history.appendMessage(thread.id, { id: 'assistant', role: 'assistant', content: '有待交付候选', runtimeTaskRunId: 'old-run' });
    const options = fixture();
    const prior = options.s;
    await options.executeTheatre(null, null, prior.theatres[0].session);
    prior.theatres[0].status = 'fragment_ready';
    prior.passageParts = [{ id: 'old-fragment', kind: 'theatre', index: 0, sceneId: 'talk', content: '' }];
    const taskConstraints = require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({
      operation: 'roleplay', savePolicy: 'project', targetResourceRefs: [chapter], memoryUpdateRequired: false,
    });
    Object.assign(prior, {
      chapterMode: 'auto_roleplay', autonomyInputVersion: 1, creationProtocolVersion: 1,
      automaticPrepared: true, ended: true, deferredTheatreProse: true, status: 'ready', phase: 'ready',
      instructionSnapshot: { author: '已冻结的作者契约' }, instructionVersion: 'frozen',
      round: 1, novelId: entry.id, ownerRunId: 'old-run', userMessageId: 'user', conversationId: thread.id,
      revision: 1, generation: 1, calls: [], candidate: { revision: 1, contents: { [chapter]: '旧稿缺少事件。' } },
      taskConstraints, routeIdentity: { connectionId: null, modelId: null, baseUrl: null, effort: null, taskReasoningPolicy: 1 },
      plotRequirements: plots.bind({ requirements: [] }, [prior.requestText], []),
    });
    await store.save(prior);
    const originalRun = { runId: 'old-run', novelId: entry.id, conversationId: thread.id, roleplay: { id: prior.id }, status: 'interrupted', version: 1 };
    await runs.save(originalRun);
    await assert.rejects(roleplay.candidateFor({ ...originalRun, entry }, prior.id, 1), { code: 'roleplay_automatic_recovery_required' });

    const owner = {
      runId: 'new-run', novelId: entry.id, entry, conversationId: thread.id, continuedFromRunId: originalRun.runId,
      requestText: '继续未完成任务，保留已保存内容，只处理尚未完成的部分。',
      executionMode: 'auto_roleplay', explicitTaskConstraints: { memoryUpdateRequired: false }, taskConstraints, items: [],
    };
    let writerCalls = 0;
    const service = {
      activeRuns: new Map([[owner.runId, owner]]), runRecords: new Map(),
      _emitEvent() {}, async _checkpointRun() {},
      async runOneShot(call) {
        assert.equal(call.purpose, 'automatic_chapter_writer');
        assert(call.text.includes('门把转动了'));
        assert(!call.text.includes('旧稿缺少事件'));
        writerCalls++;
        return { text: JSON.stringify({ changes: [{ resourceRef: chapter, content: '门把转动了。' }] }) };
      },
    };
    const recovered = await roleplay.inherit(service, owner);
    assert.notEqual(recovered.id, prior.id);
    assert.equal(recovered.candidate, null);
    assert.equal(recovered.automaticPrepared, true);
    assert.deepEqual(recovered.events.map(event => event.id), ['accepted']);
    assert.deepEqual((await store.get(prior.id)).candidate, prior.candidate);
    await roleplay.execute(service, owner, recovered, new AbortController());
    assert.equal(recovered.status, 'ready', recovered.error);
    assert.equal(writerCalls, 1);
    assert.equal((await roleplay.candidateFor(owner, recovered.id, recovered.candidate.revision)).candidate.contents[chapter], '门把转动了。\n');

    const separate = structuredClone(prior);
    separate.id = 'diverged';
    separate.narrativeState = narrative.project(separate, narrative.prepare(separate, { key: 'standard:1' }));
    await store.save(separate);
    await runs.save({ ...originalRun, version: 2, roleplay: { id: separate.id } });
    const divergentAttempt = { ...owner, runId: 'diverged-continuation', roleplay: null };
    assert.equal(await roleplay.inherit(service, divergentAttempt), null);
    assert.match(divergentAttempt.roleplayRestartReason, /不同前序/u);
    assert.deepEqual((await store.get(separate.id)).candidate, prior.candidate);

    await runs.save({ ...originalRun, version: 3, savedResources: [{ resourceRef: chapter }] });
    await assert.rejects(roleplay.inherit(service, { ...owner, runId: 'saved-continuation', roleplay: null }), { code: 'roleplay_automatic_recovery_required', message: /已有正式保存/u });
    assert.equal(await data.readChapter(entry.dir, 'chapter-001.md'), '正式版本。\n');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    await fs.rm(temp, { recursive: true, force: true });
  }
});
