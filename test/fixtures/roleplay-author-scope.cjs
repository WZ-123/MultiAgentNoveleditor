'use strict';
const { summary } = require('../../src/main/codex-runtime/roleplayProgress');

const assert = require('node:assert/strict');
const test = require('node:test');
const creation = require('../../src/main/codex-runtime/roleplayCreation');
const narrative = require('../../src/main/codex-runtime/narrativeState');
const { authorInput } = require('../../src/main/codex-runtime/roleplayAuthorInput');

const markers = ['PRIVATE_OPENING', 'PRIVATE_STATE', 'PRIVATE_PLAN', 'PRIVATE_EVENT', 'PRIVATE_CHOICE', 'PRIVATE_RECEIPT', 'PRIVATE_DRAFT', 'PRIVATE_CARD'];
const focus = 'character:a', other = 'character:b';

function session(perspective) {
  const s = {
    id: 'writer', protocolVersion: 7, agencyVersion: 2, generation: 1,
    chapterResourceRef: 'chapter:chapter-001.md',
    taskConstraints: { narrativePerspective: perspective },
    requestText: '保持叙事视角。',
    feedback: ['PRIVATE_REVIEW'], stateReviewFeedback: ['PRIVATE_REVIEW'], proseFeedback: ['PRIVATE_OLD_PROSE_REVIEW'], userDirections: ['保留人物停顿。'],
    outputs: { setup: { scene: 'PRIVATE_OPENING' } },
    scene: 'PRIVATE_STATE',
    plotPlan: [{ goal: 'PRIVATE_PLAN' }], plotProgress: [],
    previousCandidate: { contents: { 'chapter:chapter-001.md': 'PRIVATE_DRAFT' } },
    context: {
      sharedSources: [{ resourceRef: 'style:memory', content: 'STYLE_REFERENCE' }],
      actors: [{ characterRef: other, card: { content: 'PRIVATE_CARD' } }],
    },
    participants: [focus, other].map(characterRef => ({ characterRef, name: characterRef, selfFacts: [], subjectiveBaseline: [] })),
    rounds: [{ number: 1, proposals: {
      [focus]: { proposalId: 'focal-proposal', steps: [{ kind: 'act', text: 'FOCAL_CHOICE' }] },
      [other]: { proposalId: 'hidden-proposal', steps: [{ kind: 'act', text: 'PRIVATE_CHOICE' }] },
    } }],
    events: [
      { id: 'shared-event', round: 1, origin: 'speech', description: 'CANONICAL_HALF_NOT_HEARD', occurred: true },
      { id: 'private-event', round: 1, origin: 'action', description: 'PRIVATE_EVENT', occurred: true },
    ],
    perceptions: [
      { id: 'focal-receipt', eventId: 'shared-event', recipient: focus, channel: 'hearing', description: 'FOCAL_FRAGMENT' },
      { id: 'private-receipt', eventId: 'private-event', recipient: other, channel: 'sight', description: 'PRIVATE_RECEIPT' },
    ],
  };
  s.narrativeState = narrative.create(s);
  narrative.register(s.narrativeState, s.participants);
  s.narrativeState.world.fact = { backstage: 'PRIVATE_WORLD' };
  return s;
}

test('limited author without a focus gets only the brief and style, even via recorder pages and legacy direct input', () => {
  const s = session({ mode: 'limited', focusCharacterRef: null });
  const before = structuredClone(s);
  const snap = creation.snapshot(s, s.participants);
  const packet = creation.packet(snap);
  for (const marker of [...markers, 'PRIVATE_WORLD', 'PRIVATE_REVIEW', 'PRIVATE_OLD_PROSE_REVIEW', 'FOCAL_FRAGMENT', 'FOCAL_CHOICE', 'CANONICAL_HALF_NOT_HEARD']) {
    assert(!JSON.stringify(packet).includes(marker), marker);
    assert(!JSON.stringify(authorInput({ ...s, protocolVersion: 5 }, s.participants)).includes(marker), marker);
  }
  assert.equal(packet.narrativeBrief.request, s.requestText);
  assert.equal(packet.referenceContext.sharedSources[0].content, 'STYLE_REFERENCE');
  assert(packet.feedback.includes('保留人物停顿。'));
  assert.deepEqual(snap.input.recorder.chronology, []);
  const request = { binding: snap.binding, cursor: 0, round: 0, eventIds: [], characterRef: '' };
  assert.deepEqual(creation.readRecorder(s, snap, { ...request, kind: 'choices' }).choices, []);
  assert.throws(() => creation.readRecorder(s, snap, { ...request, kind: 'all', eventIds: ['private-event'] }), { code: 'roleplay_read_denied' });
  assert.deepEqual(s, before);
});

test('bound limited focus retains its exact fragment and own choice, while omniscient mode retains objective events', () => {
  const focal = session({ mode: 'limited', focusCharacterRef: focus });
  focal.previousCandidate = null;
  const input = creation.visibleInput(focal, focal.participants);
  assert.deepEqual(input.recorder.chronology, ['shared-event']);
  assert.equal(input.recorder.records.speech['shared-event'].description, 'FOCAL_FRAGMENT');
  assert(input.recorder.choices[0].proposals[focus]);
  for (const marker of [...markers, 'PRIVATE_WORLD', 'CANONICAL_HALF_NOT_HEARD']) assert(!JSON.stringify(input).includes(marker), marker);
  const omniscient = session({ mode: 'omniscient', focusCharacterRef: null });
  const full = creation.visibleInput(omniscient, omniscient.participants);
  assert.deepEqual(full.recorder.chronology, ['shared-event', 'private-event']);
  assert(full.recorder.choices[0].proposals[other]);
  assert.equal(full.narrativeState.world.fact.backstage, 'PRIVATE_WORLD');
  const unspecified = session(null);
  assert.deepEqual(creation.visibleInput(unspecified, unspecified.participants).recorder.chronology, ['shared-event', 'private-event']);
});

test('author execution and restoration exclude cached private pages and old automatic prose without blocking writing', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const rp = require('../../src/main/codex-runtime/roleplaySession');
  const data = require('../../src/main/store/novelData');
  const plots = require('../../src/main/codex-runtime/plotRequirements');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-author-unbound-focus-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = temp;
  try {
    const entry = await require('../../src/main/store/novels').createNovel({ title: '无焦点作者恢复测试', dir: path.join(temp, 'novel') });
    await data.writeCharacter(entry.dir, { id: 'a', name: '甲' });
    await data.writeChapterWithMeta(entry.dir, 'chapter-001.md', '正式版本。\n', {}, { baseContent: '' });
    await data.writeStyleMemory(entry.dir, 'STYLE_REFERENCE');
    for (const [executionMode, deferredTheatreProse, creationProtocolVersion] of [['roleplay', false, 1], ['roleplay', false, 0], ['auto_roleplay', true, 1], ['auto_roleplay', false, 1]]) {
      const chapter = 'chapter:chapter-001.md';
      const history=require('../../src/main/store/chatHistory');
      const thread=await history.createThread({novelId:entry.id,title:'作者恢复测试'});
      const originalRunId=executionMode+'-'+deferredTheatreProse+'-'+creationProtocolVersion;
      const run = {
        runId:originalRunId, conversationId:thread.id, entry, novelId: entry.id, executionMode, creationProtocolVersion, items: [],
        requestText: '写门口下雨，只用有限视角。',
        explicitTaskConstraints: { memoryUpdateRequired: false },
        taskConstraints: require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({
          operation: 'roleplay', savePolicy: 'project', targetResourceRefs: [chapter], memoryUpdateRequired: false,
          narrativePerspective: { mode: 'limited', focusCharacterRef: null },
        }),
      };
      await history.appendMessage(thread.id,{id:'original-user',role:'user',content:run.requestText});
      await history.appendMessage(thread.id,{id:'original-assistant',role:'assistant',content:'原候选等待恢复',runtimeTaskRunId:run.runId});
      const s = await rp.createSession(run);
      const stale = session(run.taskConstraints.narrativePerspective);
      Object.assign(s, {
        ended: true, chapterResourceRef: chapter, scene: stale.scene, events: stale.events, rounds: stale.rounds,
        perceptions: stale.perceptions, previousCandidate: stale.previousCandidate, craftContract: null,
        participants: stale.participants.slice(0, 1), boundParticipantRefs: [focus],
        pendingReadHistory: [{ binding: 'old-binding', records: [{ id: 'hidden', description: 'PRIVATE_REBOUND_PAGE' }] }],
        plotRequirements: plots.bind({ requirements: [] }, [run.requestText], []),
        status: 'ready', candidateRevision: 4, candidate: { revision: 4, contents: { [chapter]: 'PRIVATE_STALE_READY' } },
      });
      if (!creationProtocolVersion)s.outputs['author:0']={content:'PRIVATE_LEGACY_AUTHOR_CACHE',needsReplay:false,feedback:'',fromRound:0};
      if (executionMode === 'auto_roleplay') Object.assign(s, {
        automaticPrepared: true,
        deferredTheatreProse,
        passageParts: [{ kind: 'standard', index: 0, content: 'PRIVATE_AUTOMATIC_PASSAGE' }],
        automaticDraft: 'PRIVATE_AUTOMATIC_FALLBACK',
      });
      let calls = 0;
      const service = {
        activeRuns: new Map([[run.runId, run]]), runRecords: new Map(),
        _emitEvent() {}, async _checkpointRun() {},
        async runOneShot(call) {
          calls++;
          assert.equal(call.purpose, executionMode === 'roleplay' ? 'roleplay_author' : 'automatic_chapter_writer');
          for (const marker of [...markers, 'PRIVATE_REBOUND_PAGE', 'PRIVATE_AUTOMATIC_PASSAGE', 'PRIVATE_AUTOMATIC_FALLBACK', 'PRIVATE_LEGACY_AUTHOR_CACHE', 'PRIVATE_STALE_READY']) assert(!call.text.includes(marker), marker);
          assert(call.text.includes('尚未绑定焦点人物'));
          if (executionMode === 'auto_roleplay') {
            const draft = { participantCharacterRefs: [], narrativePerspective: { mode: 'limited', focusCharacterRef: null }, changes: [{ resourceRef: chapter, content: '门口落着雨。' }] };
            assert.deepEqual(require('../../src/main/codex-runtime/structuredOutputSchema').shapeErrors(draft.narrativePerspective, call.outputSchema.properties.narrativePerspective), []);
            return { text: JSON.stringify(draft) };
          }
          if (!creationProtocolVersion) return { text: JSON.stringify({ content: '门口落着雨。', needsReplay: false, feedback: '', fromRound: 0 }) };
          const packet = JSON.parse(call.text);
          assert.deepEqual(packet.readHistory, []);
          const readRequest = { binding: packet.binding, eventIds: [], round: 0, kind: 'sources', characterRef: '', cursor: 0, sourceRefs: ['style:memory'] };
          const reply = JSON.parse(await call.identityDialogue({ text: JSON.stringify({ kind: 'read', content: '', feedback: '', fromRound: 0, readRequest }) }));
          assert.equal(reply.readResult.sources[0].content.trim(), 'STYLE_REFERENCE');
          return { text: JSON.stringify({ kind: 'draft', content: '门口落着雨。', feedback: '', fromRound: 0, readRequest }) };
        },
      };
      const store = require('../../src/main/store/roleplaySessions');
      await store.save(s);
      await assert.rejects(rp.candidateFor(run,s.id,4),{code:'roleplay_author_scope_recovery_required'});
      run.roleplay = summary(s);
      run.taskConstraints.savePolicy = 'chat_only';
      await require('../../src/main/store/chatRuns').save({ ...run, entry: undefined, status: 'running' });
      const host = rp.attachHost(service);
      try {
        await assert.rejects(rp.request(run,'state'),{code:'roleplay_author_scope_recovery_required'});
        const resumedRun={...run,runId:run.runId+'-resumed',roleplay:null,continuedFromRunId:run.runId,items:[],
          requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
        const resumed=await rp.inherit(service,resumedRun);
        assert(resumed);
        assert.notEqual(resumed.id,s.id);
        assert.equal(resumed.status,'running');
        service.activeRuns.set(resumedRun.runId,resumedRun);
        await rp.execute(service, resumedRun, resumed, new AbortController());
        assert.equal(resumed.status, 'ready', resumed.error);
        assert.equal(calls, 1);
        assert.equal(resumed.candidate.contents[chapter], '门口落着雨。\n');
        assert.match(resumed.historyNotice, /尚未绑定焦点人物/u);
        assert.equal((await rp.candidateFor(resumedRun,resumed.id,resumed.candidate.revision)).candidate.contents[chapter],'门口落着雨。\n');
        assert.equal((await store.get(s.id)).candidate.contents[chapter],'PRIVATE_STALE_READY');
        await require('../../src/main/store/chatRuns').save({ ...resumedRun, entry: undefined, status: 'running' });
        const inline = await rp.request(resumedRun,'state');
        assert.equal(inline.candidate.contents[chapter],'门口落着雨。\n');
      } finally { host.stop(); await host.settled(); }
    }
    assert.equal(await data.readChapter(entry.dir, 'chapter-001.md'), '正式版本。\n');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    await fs.rm(temp, { recursive: true, force: true });
  }
});
