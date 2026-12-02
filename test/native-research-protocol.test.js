'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
const { createResearchTools } = require('../src/main/import/nativeResearchTools');
const deepseek = require('../src/main/import/deepseekSearch');
const route = { connection: { kind: 'api', baseUrl: 'https://api.deepseek.com' }, apiKey: 'fixture-only', model: { id: 'fixture-flash', verification: { tools: 'ok' } } };

function host() {
  const service = Object.create(CodexSessionService.prototype);
  require('node:events').EventEmitter.call(service);
  service.activeRuns = new Map();
  service.knownThreads = new Set();
  service.notificationQueue = Promise.resolve();
  service.ledger = { record: async () => {} };
  service._updateProgress = async () => {};
  service._checkpointRun = async () => {};
  service.archiveThread = async () => {};
  service._finishRun = id => service.activeRuns.delete(id);
  service.interrupt = async ({ runId }) => { const run = service.activeRuns.get(runId); if (run) run.interruptionRequested = true; };
  return service;
}

test('dynamic tool dispatch binds both thread and turn and rejects project tool authority', async () => {
  const service = host();
  const calls = [];
  const run = { runId: 'research', threadId: 'research-thread', turnId: 'research-turn', researchTools: { execute: async (...args) => { calls.push(args); return { content: '原文' }; } } };
  service.activeRuns.set(run.runId, run);
  service.activeRuns.set('chat', { runId: 'chat', threadId: 'chat-thread', turnId: 'chat-turn' });
  const params = { threadId: run.threadId, turnId: run.turnId, tool: 'fetch_web', arguments: { url: 'https://example.org/' } };
  for (const bad of [{ ...params, threadId: 'foreign' }, { ...params, turnId: 'foreign' }, { ...params, threadId: 'chat-thread', turnId: 'chat-turn' }, { ...params, threadId: undefined }]) {
    await assert.rejects(service._handleServerRequest('item/tool/call', bad), error => error.code === 'tool_scope_denied');
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await service._handleServerRequest('item/tool/call', params), { success: true, contentItems: [{ type: 'inputText', text: '{"content":"原文"}' }] });
  assert.deepEqual(calls, [['fetch_web', params.arguments]]);
  for (const state of ['interruptionRequested', 'finalizing']) {
    run[state] = true;
    await assert.rejects(service._handleServerRequest('item/tool/call', params), error => error.code === 'tool_scope_denied');
    delete run[state];
  }
});

test('tool failure is a public failure result; host neither retries nor fabricates success', async () => {
  const service = host();
  let calls = 0;
  const run = { runId: 'r', threadId: 't', turnId: 'turn', researchTools: { execute: async () => { calls++; throw Object.assign(new Error('site unavailable'), { status: 404, responseBody: { error: { code: 'not_found' } } }); } } };
  service.activeRuns.set(run.runId, run);
  const result = await service._handleServerRequest('item/tool/call', { threadId: 't', turnId: 'turn', tool: 'fetch_web', arguments: { url: 'https://example.org/' } });
  assert.equal(result.success, false);
  assert.deepEqual(JSON.parse(result.contentItems[0].text), { error: 'site unavailable', status: 404, body: { error: { code: 'not_found' } } });
  assert.equal(calls, 1);
  assert.equal(service.activeRuns.get('r'), run);
});

test('in-flight callback cannot return successful evidence after cancellation', async () => {
  const service = host();
  let resolve;
  const run = { runId: 'r', threadId: 't', turnId: 'turn', researchTools: { execute: () => new Promise(done => { resolve = done; }) } };
  service.activeRuns.set(run.runId, run);
  const pending = service._handleServerRequest('item/tool/call', { threadId: 't', turnId: 'turn', tool: 'fetch_web', arguments: {} });
  await new Promise(done => setImmediate(done));
  run.interruptionRequested = true;
  resolve({ content: 'late page' });
  assert.equal((await pending).success, false);
});

test('one-shot research refuses write/project/identity contexts before any runtime call', async () => {
  const service = host();
  service._startThread = () => { throw Error('must not start'); };
  for (const extra of [{ readOnly: false }, { webSearch: false }, { isolatedIdentity: true }, { novelId: 'foreign-project' }]) {
    await assert.rejects(service.runOneShot({ readOnly: true, webSearch: true, researchTools: {}, ...extra }), /独立只读研究/);
  }
});

test('thread start exposes dynamic definitions while disabling provider web search and project MCP', async () => {
  const service = host();
  const definitions = [{ name: 'fetch_web', inputSchema: { type: 'object' } }];
  let request;
  let configOptions;
  const client = { request: async (method, args) => { request = { method, args }; return { thread: { id: 't' } }; } };
  service.initializedClient = client;
  service.processManager = { runDirectory: '/fixture/research' };
  service._ensureProcess = async () => client;
  service._threadConfig = async (_, __, ___, options) => { configOptions = options; return { web_search: 'disabled' }; };
  await service._startThread(route, { runId: 'r', novelId: '', includeMcp: false, disableAgents: true, webSearch: true, researchTools: { definitions } });
  assert.deepEqual(configOptions, { includeMcp: false, disableAgents: true, webSearch: false, readSourceFiles: false });
  assert.equal(request.method, 'thread/start');
  assert.deepEqual(request.args.dynamicTools, definitions);
  assert.equal(request.args.sandbox, 'read-only');
  assert.equal(request.args.approvalPolicy, 'never');
  assert.equal(request.args.allowProviderModelFallback, false);
});

test('native failed dynamic call remains recoverable and does not interrupt the research turn', async () => {
  const service = host();
  const interrupts = [];
  service.processManager = { request: async (...args) => interrupts.push(args) };
  const run = { runId: 'r', threadId: 't', turnId: 'turn', items: [], researchTools: {}, committedResources: [] };
  service.activeRuns.set(run.runId, run);
  const emitted = [];
  service._emitEvent = event => emitted.push(event);
  await service._onNotification({ method: 'item/completed', params: { threadId: 't', turnId: 'turn', item: { id: 'call', type: 'dynamicToolCall', tool: 'fetch_web', status: 'failed', error: { message: '404' } } } });
  assert.equal(interrupts.length, 0);
  assert.equal(run.items[0].status, 'failed');
  assert.ok(!emitted.some(event => event.type === 'turn_failed'));
});

test('evidence records only successfully fetched exact text; cancellation closes subsequent calls', async () => {
  const original = deepseek.createDeepSeekSearchClient;
  const content = '# 原文\n限制与代价。\n链接 https://unread.example/';
  let fetches = 0;
  deepseek.createDeepSeekSearchClient = () => ({ search: async () => ({ results: [{ url: 'https://unread.example/', summary: '摘要不能充当已读正文' }] }), fetchPage: async url => { fetches++; if (url.includes('failed')) throw Object.assign(new Error('failed page'), { status: 404 }); return { url, content }; } });
  try {
    const tools = createResearchTools(route, {});
    await tools.execute('search_web', { query: '原文' });
    assert.equal(tools.evidence().blocks.length, 0);
    await assert.rejects(tools.execute('fetch_web', { url: 'https://failed.example/' }));
    assert.equal(tools.evidence().blocks.length, 0);
    await assert.rejects(tools.execute('write_novel', {}), /未授权/);
    await tools.execute('fetch_web', { url: 'https://example.org/page' });
    assert.deepEqual(tools.evidence().blocks, [{ id: 'web-0', url: 'https://example.org/page', text: content, sha256: crypto.createHash('sha256').update(content).digest('hex') }]);
    const snapshot = tools.evidence();
    snapshot.blocks[0].text = 'changed';
    assert.equal(tools.evidence().blocks[0].text, content);
    assert.deepEqual(tools.activity.map(entry => entry.success), [true, false, true]);
    tools.close();
    await assert.rejects(tools.execute('fetch_web', { url: 'https://example.org/late' }), { name: 'AbortError' });
    assert.equal(fetches, 2);
  } finally { deepseek.createDeepSeekSearchClient = original; }
});

test('one-shot passes fetched evidence to inspector and closes tools after completion', async () => {
  const service = host();
  let closed = 0;
  let payload;
  let inspected;
  const researchTools = { definitions: [], activity: [{ success: true }], evidence: () => ({ blocks: [{ url: 'https://example.org/', text: '完整原文' }] }), close: () => { closed++; } };
  service._startThread = async (_, args) => { payload = args; return 't'; };
  service._startNativeTurn = async () => {
    const run = [...service.activeRuns.values()][0];
    setImmediate(() => { run.text = '{}'; service.emit('event', { type: 'turn_completed', runId: run.runId }); });
    return { turn: { id: 'turn' } };
  };
  const response = await service.runOneShot({ route, readOnly: true, webSearch: true, researchTools, inspectWebResult: async result => { inspected = result; } });
  assert.equal(payload.includeMcp, false);
  assert.equal(payload.disableAgents, true);
  assert.deepEqual(response.webEvidence, researchTools.evidence());
  assert.equal(response, inspected);
  response.researchActivity[0].success = false;
  assert.equal(researchTools.activity[0].success, true);
  assert.equal(closed, 1);
  assert.equal(service.activeRuns.size, 0);
});

test('native can choose another URL after a failed dynamic call in the same turn', async () => {
  const service = host();
  const calls = [];
  let closed = 0;
  const tools = { definitions: [], activity: [], close: () => { closed++; }, evidence: () => ({ blocks: [] }), execute: async (_, args) => {
    calls.push(args.url);
    if (calls.length === 1) throw Object.assign(new Error('blocked'), { status: 403 });
    return { content: '第二个来源完整原文', url: args.url };
  } };
  service._startThread = async () => 't';
  service._startNativeTurn = async () => {
    const run = [...service.activeRuns.values()][0];
    setImmediate(async () => {
      // These separate callbacks represent two tool choices from the native
      // turn, rather than an application retry or an application model loop.
      for (const url of ['https://blocked.example/', 'https://readable.example/']) {
        const result = await service._handleServerRequest('item/tool/call', { threadId: 't', turnId: run.turnId, tool: 'fetch_web', arguments: { url } });
        assert.equal(result.success, url.includes('readable'));
      }
      run.text = '{"complete":true}';
      service.emit('event', { runId: run.runId, type: 'turn_completed' });
    });
    return { turn: { id: 'turn' } };
  };
  const response = await service.runOneShot({ route, readOnly: true, webSearch: true, researchTools: tools });
  assert.deepEqual(calls, ['https://blocked.example/', 'https://readable.example/']);
  assert.equal(response.text, '{"complete":true}');
  assert.equal(closed, 1);
});

test('abort interrupts the active one-shot, closes callbacks and archives its own thread', async () => {
  const service = host();
  const controller = new AbortController();
  const requests = [];
  const archived = [];
  let closed = 0;
  service.processManager = { request: async (...args) => requests.push(args) };
  service.archiveThread = async id => archived.push(id);
  service._startThread = async () => 'research-thread';
  service._startNativeTurn = async () => { setImmediate(() => controller.abort()); return { turn: { id: 'research-turn' } }; };
  await assert.rejects(service.runOneShot({ route, readOnly: true, webSearch: true, abortSignal: controller.signal, researchTools: { definitions: [], close: () => { closed++; } } }), error => error.code === 'turn_interrupted');
  assert.equal(closed, 1);
  assert.equal(service.activeRuns.size, 0);
  assert.deepEqual(archived, ['research-thread']);
  assert.deepEqual(requests, [['turn/interrupt', { threadId: 'research-thread', turnId: 'research-turn' }]]);
});

test('abort during native startup cleans up and interrupts the late turn result', async () => {
  const service = host();
  const controller = new AbortController();
  const requests = [];
  const archived = [];
  let release;
  let entered;
  let closed = 0;
  const begun = new Promise(resolve => { entered = resolve; });
  service.processManager = { request: async (...args) => requests.push(args) };
  service.archiveThread = async id => archived.push(id);
  service._startThread = async () => 'research-thread';
  service._startNativeTurn = async () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const pending = service.runOneShot({ route, readOnly: true, webSearch: true, abortSignal: controller.signal, researchTools: { definitions: [], close: () => { closed++; } } });
  const rejected = assert.rejects(pending, error => error.code === 'turn_interrupted');
  await begun;
  controller.abort();
  await rejected;
  assert.equal(service.activeRuns.size, 0);
  assert.equal(service.listenerCount('event'), 0);
  assert.equal(closed, 1);
  assert.deepEqual(archived, ['research-thread']);
  release({ turn: { id: 'late-turn' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests.some(([method, params]) => method === 'turn/interrupt' && params.threadId === 'research-thread' && params.turnId === 'late-turn'));
});
