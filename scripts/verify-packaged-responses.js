'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { createFakeResponsesServer } = require('../test/fixtures/fake-responses-server');

function assertPublicSurface(value, publicMarker, privateMarker, label) {
  const serialized = JSON.stringify(value ?? null);
  assert.ok(serialized.includes(publicMarker), `${label} must contain the public response`);
  assert.ok(!serialized.includes(privateMarker), `${label} must not expose private reasoning`);
}

async function awaitWithAbort(operation, signal, label) {
  if (signal.aborted) throw signal.reason;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(signal.reason ?? new Error(label));
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([operation(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function verifyReasoningEvidence({ privateMarker, publicMarker, nativeReasoning, ui, feedback, diagnostics }) {
  assert.ok(typeof privateMarker === 'string' && privateMarker.trim().length > 0, 'private marker must be nonempty');
  assert.ok(typeof publicMarker === 'string' && publicMarker.trim().length > 0, 'public marker must be nonempty');
  assert.ok(privateMarker !== publicMarker, 'reasoning markers must be distinct');
  assert.ok(!privateMarker.includes(publicMarker) && !publicMarker.includes(privateMarker), 'reasoning markers must not overlap');
  assert.ok(JSON.stringify(nativeReasoning ?? null).includes(privateMarker), 'native reasoning must retain the private control');
  const surfaces = [
    ['UI events', ui?.events],
    ['UI run state', ui?.runState],
    ['UI conversation state', ui?.conversationState],
    ['UI history', ui?.history],
    ['feedback outbox', feedback?.outbox],
    ['feedback relay fields', feedback?.relayFields],
    ['diagnostic task log', diagnostics?.taskLog],
    ['diagnostic feedback logs', diagnostics?.feedbackLogs],
  ];
  for (const [label, value] of surfaces) assertPublicSurface(value, publicMarker, privateMarker, label);
  return { reasoningRedacted: true, reasoningRedaction: { ui: true, feedback: true, diagnostics: true } };
}

function registerProbeIpc(appAsar, onSend) {
  const Module = require('node:module');
  const handlers = new Map();
  const originalLoad = Module._load;
  const ipcFiles = new Set(['codex.js', 'chatHistory.js', 'feedback.js'].map(name => path.join(appAsar, 'src/main/ipc', name)));
  const electron = {
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    webContents: { getAllWebContents: () => [{ isDestroyed: () => false, send: onSend }] },
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'electron' && ipcFiles.has(parent?.filename)) return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const requireFromPackage = relative => require(path.join(appAsar, relative));
    requireFromPackage('src/main/ipc/codex.js').registerCodexIpc();
    requireFromPackage('src/main/ipc/chatHistory.js').registerChatHistoryIpc();
    requireFromPackage('src/main/ipc/feedback.js').registerFeedbackIpc(() => null);
  } finally {
    Module._load = originalLoad;
  }
  return async (channel, payload) => {
    const handler = handlers.get(channel);
    assert.ok(handler, `packaged IPC handler is missing: ${channel}`);
    const reply = await handler({}, payload);
    assert.ok(reply?.ok === true, `packaged IPC request failed: ${channel}`);
    return reply.value;
  };
}

async function verifyPackagedReasoning({ appAsar, service, verifiedRoute, privateMarker, publicMarker, signal }) {
  const requireFromPackage = relative => require(path.join(appAsar, relative));
  const manager = service.processManager;
  const modelConfig = requireFromPackage('src/main/modelConfig');
  const savedActiveRoute = modelConfig.activeRoute;
  const clientEvents = requireFromPackage('src/main/events/clientEvents');
  const desktopEvents = [];
  const lanEvents = [];
  const nativeReasoning = [];
  const nativeDeltas = [];
  const runId = randomUUID();
  const terminal = Promise.withResolvers();
  const capture = (events, channel, event) => {
    if (channel !== 'mana:codex:event' || event?.runId !== runId) return;
    events.push(event);
    if (['turn_completed', 'turn_failed', 'turn_interrupted'].includes(event.type)) terminal.resolve(event);
  };
  const invoke = registerProbeIpc(appAsar, (channel, event) => capture(desktopEvents, channel, event));
  const unsubscribe = clientEvents.subscribe(({ channel, payload }) => capture(lanEvents, channel, payload));
  const observe = message => {
    if (message.method === 'item/completed' && message.params?.item?.type === 'reasoning') nativeReasoning.push(message.params);
    if (message.method === 'item/reasoning/summaryTextDelta') nativeDeltas.push(message);
  };
  manager.on('notification', observe);
  try {
    modelConfig.activeRoute = async () => verifiedRoute;
    const thread = await invoke('mana:chatHistory:createThread', { title: 'release fixture' });
    assert.ok(typeof thread.id === 'string' && thread.id.length > 0, 'created thread must have an app conversation id');
    const started = await awaitWithAbort(() => invoke('mana:codex:startTurn', {
      runId, conversationId: thread.id, text: 'A plain fixture request.',
    }), signal, 'startTurn did not finish');
    assert.ok(started.runId === runId && started.conversationId === thread.id, 'startTurn must preserve app run identities');
    assert.ok(typeof started.threadId === 'string' && started.threadId.length > 0, 'startTurn must return a nonempty native thread id');
    assert.ok(typeof started.turnId === 'string' && started.turnId.length > 0, 'startTurn must return a native turn id');
    const terminalEvent = await awaitWithAbort(() => terminal.promise, signal, 'terminal run event did not arrive');
    assert.ok(terminalEvent.type === 'turn_completed', 'reasoning fixture run must complete');
    const nativeParams = nativeReasoning.find(params => params.threadId === started.threadId && params.turnId === started.turnId &&
      Array.isArray(params.item.summary) && params.item.summary.includes(privateMarker));
    assert.ok(nativeParams, 'native reasoning notification must match the started thread and turn');
    const privateText = nativeParams.item.summary.find(text => text === privateMarker);
    assert.ok(privateText === privateMarker, 'native reasoning summary must contain the exact private control');
    const nativeDelta = nativeDeltas.find(message => message.params?.threadId === started.threadId && message.params?.turnId === started.turnId &&
      message.params?.delta === privateMarker);
    assert.ok(nativeDelta, 'native reasoning summary delta must match the started thread, turn, and private control');
    assert.ok(isDeepStrictEqual(desktopEvents, lanEvents), 'desktop and LAN event streams must match');
    assert.ok(desktopEvents.some(event => event.type === 'text_delta' && event.delta === publicMarker), 'desktop events must contain the public text delta');
    const itemEvent = desktopEvents.find(event => event.type === 'item_completed' && event.item?.type === 'agentMessage' && event.item.text === publicMarker);
    assert.ok(itemEvent, 'desktop events must contain the completed public agent message');
    assert.ok(!JSON.stringify(desktopEvents).includes(privateMarker), 'desktop events must not expose private reasoning');
    assert.ok(!JSON.stringify(lanEvents).includes(privateMarker), 'LAN events must not expose private reasoning');
    const publicItem = itemEvent.item;
    const nativeLogValues = [nativeParams.item, nativeDelta, publicItem];
    const runState = await invoke('mana:codex:getRunState', { runId });
    const conversationState = await invoke('mana:codex:getConversationState', { conversationId: thread.id });
    const history = await invoke('mana:chatHistory:getThread', { threadId: thread.id });
    const identities = { runId, conversationId: thread.id, threadId: started.threadId, turnId: started.turnId };
    for (const [label, run] of [['run state', runState], ['conversation run state', conversationState?.run]]) {
      assert.ok(run, `${label} must exist`);
      for (const [key, value] of Object.entries(identities)) assert.ok(run[key] === value, `${label} has an incorrect ${key}`);
      assert.ok(run.status === 'completed' && run.text === publicMarker, `${label} must retain the completed public response`);
    }
    assert.ok(Array.isArray(history.branch) && Array.isArray(history.messages), 'persisted history must contain branch and message arrays');
    const isPublicAssistant = message => message?.role === 'assistant' && message.runtimeTaskRunId === runId && message.text === publicMarker;
    const assistantMessage = history.branch.findLast(isPublicAssistant);
    assert.ok(assistantMessage, 'history branch must persist the public assistant response');
    assert.ok(history.messages.some(isPublicAssistant), 'history messages must persist the public assistant response');
    const payload = requireFromPackage('src/domain/chatFeedbackPayload.mjs').buildQuickFeedbackPayload({
      includeLogs: true, includeScreenshot: false, issueTitle: 'release fixture', actualBehavior: 'synthetic',
      messages: history.branch, activeThread: history, sessionId: thread.id,
      recentRendererLogs: nativeLogValues.map(value => ({
        source: 'renderer-console', level: 'warn', message: JSON.stringify(value),
      })),
    });
    assert.ok(Array.isArray(payload.recentLogs?.renderer), 'UI feedback must contain grouped renderer logs');
    assertPublicSurface(payload.recentLogs.renderer, publicMarker, privateMarker, 'UI renderer logs');
    const recentLogBuffer = requireFromPackage('src/main/store/recentLogBuffer');
    for (const entry of nativeLogValues.map(value => ({
      source: 'codex', level: 'warn', message: JSON.stringify(value),
    }))) recentLogBuffer.appendEntry(entry);
    const receipt = await invoke('mana:feedback:submit', { payload, options: { includeScreenshot: false } });
    assert.ok(typeof receipt.feedbackId === 'string' && receipt.feedbackId.length > 0, 'feedback submission must return a receipt id');
    const outboxStore = requireFromPackage('src/main/store/feedbackOutbox');
    const outbox = await outboxStore.getRecord(receipt.feedbackId);
    const storedOutbox = JSON.parse(await fs.readFile(outboxStore.feedbackPath(receipt.feedbackId), 'utf8'));
    assertPublicSurface(storedOutbox, publicMarker, privateMarker, 'stored feedback outbox');
    assert.ok(Array.isArray(outbox?.payload?.chatContext?.recentMessages), 'outbox must persist recent chat messages');
    assert.ok(outbox.payload.chatContext.recentMessages.some(message => message?.role === 'assistant' &&
      message.id === assistantMessage.id && message.text === assistantMessage.text), 'outbox recent messages must contain the public assistant response');
    for (const group of ['renderer', 'codex']) {
      const logs = outbox.payload.recentLogs?.[group];
      assert.ok(Array.isArray(logs), `outbox ${group} logs must be an array`);
      assertPublicSurface(logs, publicMarker, privateMarker, `outbox ${group} logs`);
    }
    const relayFields = requireFromPackage('src/main/feishu/fieldMapper').toBitableFields(outbox);
    assert.ok(relayFields.payloadJson === JSON.stringify(outbox.payload), 'relay fields must retain the complete persisted payload');
    assertPublicSurface(relayFields.payloadJson, publicMarker, privateMarker, 'relay payload JSON');
    const journalRunId = randomUUID();
    const layout = requireFromPackage('src/main/store/paths').ensureLayout();
    const appEventBus = requireFromPackage('src/main/events/appEventBus');
    await appEventBus.emit({ runId: journalRunId, kind: 'thinking', data: { text: privateText } });
    await appEventBus.emit({ runId: journalRunId, kind: 'text', data: { text: assistantMessage.text } });
    const taskLog = (await fs.readFile(path.join(layout.logs, `${journalRunId}.jsonl`), 'utf8')).trim().split(/\r?\n/u).map(line => JSON.parse(line));
    const thinkingRow = taskLog.find(row => row.kind === 'thinking');
    assert.ok(thinkingRow && isDeepStrictEqual(thinkingRow.data, { redacted: true, charCount: privateMarker.length }), 'task journal must redact reasoning with its character count');
    assert.ok(taskLog.some(row => row.kind === 'text' && row.data?.text === publicMarker), 'task journal must retain the identifiable public response');
    return verifyReasoningEvidence({
      privateMarker, publicMarker, nativeReasoning: nativeParams,
      ui: { events: desktopEvents, runState, conversationState, history },
      feedback: { outbox, relayFields },
      diagnostics: { taskLog, feedbackLogs: outbox.payload.recentLogs },
    });
  } finally {
    modelConfig.activeRoute = savedActiveRoute;
    manager.off('notification', observe);
    unsubscribe();
  }
}

// Executed by the packaged Electron binary in Node mode. Only the provider is
// local. The host, app-server binary and MCP child come from the package.
async function verifiedAppArchivePath(requestedResources, loadedResources) {
  const requestedDirectory = await fs.realpath(requestedResources);
  const loadedDirectory = await fs.realpath(loadedResources);
  assert.equal(requestedDirectory, loadedDirectory);
  return path.join(requestedDirectory, 'app.asar');
}

async function verifyPackagedResponses(resourcesRoot) {
  const appAsar = await verifiedAppArchivePath(resourcesRoot, process.resourcesPath);
  const service = require(path.join(appAsar, 'src/main/codex-runtime')).getCodexSessionService();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const privateMarker = `private-reasoning-${randomUUID()}`;
  const publicMarker = `public-response-${randomUUID()}`;
  let phase = 'mcp';
  let toolReturned = false;
  const provider = await createFakeResponsesServer({
    async respond(body) {
      if (phase === 'cancellation') {
        entered.resolve();
        await release.promise;
        return { text: 'LATE_FIXTURE_RESPONSE' };
      }
      if (phase === 'reasoning') return { text: publicMarker, reasoningSummary: privateMarker };
      const result = body.input?.find(item => item.type === 'function_call_output' && JSON.stringify(item.output).includes('responses+mcp'));
      if (result) {
        toolReturned = true;
        return { text: 'true' };
      }
      return { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} };
    },
  });
  const route = () => ({
    connection: {
      id: 'release-fixture', name: 'Release fixture', kind: 'api', templateId: 'custom',
      baseUrl: provider.origin, auth: { mode: 'bearer' }, discovery: { status: 'ok' },
    },
    model: { id: 'release-fixture', capabilities: {}, verification: {} },
    apiKey: 'inert-loopback-fixture', credentialRevision: 1, fingerprint: 'release-fixture',
  });
  const timeout = AbortSignal.timeout(55000);
  const controller = new AbortController();
  try {
    const verifiedRoute = route();
    const verified = await service.verifyModel({ mode: 'tools', candidateRoute: verifiedRoute, signal: timeout });
    assert.equal(verified.ok, true);
    assert.equal(toolReturned, true, 'packaged MCP result must be returned to the provider');

    phase = 'reasoning';
    const reasoningEvidence = await verifyPackagedReasoning({
      appAsar,
      service,
      verifiedRoute,
      privateMarker,
      publicMarker,
      signal: timeout,
    });

    phase = 'cancellation';
    const started = Promise.withResolvers();
    const interrupted = Promise.withResolvers();
    timeout.throwIfAborted();
    const waitForAbort = new Promise((_, reject) => timeout.addEventListener('abort', () => reject(timeout.reason), { once: true }));
    const manager = service.processManager;
    let targetThread;
    let targetTurn;
    const observe = ({ method, params }) => {
      if (method === 'turn/started') {
        started.resolve({ threadId: params.threadId, turnId: params.turn?.id });
      }
      if (method === 'turn/completed' && params.threadId === targetThread && params.turn?.id === targetTurn &&
          ['interrupted', 'cancelled'].includes(params.turn.status)) interrupted.resolve();
    };
    manager.on('notification', observe);
    try {
      const pending = service.verifyModel({ mode: 'responses', candidateRoute: route(), signal: AbortSignal.any([controller.signal, timeout]) });
      const rejected = assert.rejects(pending, { code: 'setup_cancelled' });
      await Promise.race([entered.promise, rejected.then(() => { throw new Error('verification cancelled before provider entry'); }), waitForAbort]);
      const nativeTurn = await Promise.race([started.promise, waitForAbort]);
      const runs = [...service.activeRuns.values()];
      assert.equal(runs.length, 1, 'the held probe must be the only active run');
      targetThread = runs[0].threadId;
      targetTurn = runs[0].turnId;
      assert.ok(targetThread && targetTurn);
      assert.deepEqual(nativeTurn, { threadId: targetThread, turnId: targetTurn });
      controller.abort();
      await Promise.all([rejected, Promise.race([interrupted.promise, waitForAbort])]);
    } finally {
      manager.off('notification', observe);
    }
    return { fakeProviderMcpTurn: true, cancellation: true, ...reasoningEvidence };
  } finally {
    controller.abort();
    release.resolve();
    await service.dispose();
    await provider.close();
  }
}

module.exports = { verifyReasoningEvidence, verifiedAppArchivePath };

if (require.main === module) {
  verifyPackagedResponses(process.argv[2]).then(
    evidence => fs.writeFile(process.argv[3], JSON.stringify(evidence)),
  ).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
