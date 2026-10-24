'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { createDeepSeekNoReasoningBridge } = require('../src/main/codex-runtime/deepseekNoReasoningBridge');

async function run() {
  const received = [];
  const wire = Buffer.from('event: response.output_text.delta\ndata: {"delta":"叙述与判断。"}\n\nevent: response.completed\ndata: {}\n\n');
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    // Split within UTF-8 characters: the proxy must forward bytes unchanged.
    for (const byte of wire) response.write(Buffer.from([byte]));
    response.end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const bridge = await createDeepSeekNoReasoningBridge(`http://127.0.0.1:${upstream.address().port}`, { topP: 0.95 });
  try {
    for (const effort of ['max', 'high']) {
      const body = {
        model: 'deepseek-flash', reasoning: { effort }, top_p: 1, stream: true,
        input: [{ type: 'reasoning', id: 'r' }, { type: 'function_call_output', call_id: 'c', output: '文风资料' }],
        tools: [{ type: 'custom', name: 'apply_patch' }, { type: 'namespace', name: 'novel', tools: [{ type: 'function', name: 'read' }] }],
        tool_choice: 'auto', max_output_tokens: 24000,
      };
      const response = await fetch(`${bridge.baseUrl}/responses?fixture=1`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer fixture' }, body: JSON.stringify(body),
      });
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), wire);
      const request = received.at(-1);
      assert.equal(request.url, '/responses?fixture=1');
      assert.equal(request.auth, 'Bearer fixture');
      assert.deepEqual(request.body, { ...body, top_p: effort === 'max' ? 0.95 : 1 });
    }
    const modelConfig = require('../src/main/modelConfig');
    const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
    const activeRoute = modelConfig.activeRoute;
    const service = Object.create(CodexSessionService.prototype);
    try {
      const deepseek = { connection: { kind: 'api', templateId: 'deepseek' }, reasoningEffort: 'low' };
      modelConfig.activeRoute = async () => deepseek;
      service._highestChatRoute = async route => { assert.equal(route, deepseek); return { ...route, reasoningEffort: 'max' }; };
      assert.equal((await service._defaultTaskRoute()).reasoningEffort, 'max');
      const kimi = { connection: { kind: 'api', templateId: 'kimi' }, reasoningEffort: 'low' };
      modelConfig.activeRoute = async () => kimi;
      assert.equal(await service._defaultTaskRoute(), kimi);
    } finally { modelConfig.activeRoute = activeRoute; }
  } finally {
    await bridge.close();
    await new Promise(resolve => upstream.close(resolve));
  }
  console.log('deepseek-thinking-defaults: ok (wire sampling, tools/history, UTF-8 SSE, default routing)');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
