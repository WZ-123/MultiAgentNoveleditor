'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-native-truncation-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  let phase = 'verification';
  const wire = [];
  const server = http.createServer(async (request, response) => {
    try {
      const chunks=[];for await (const chunk of request)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const intent = require('./fixtures/fake-responses-server').taskIntentFixture(body);
      let delta, finishReason;
      if (phase === 'verification') {
        const text = JSON.stringify(body.messages.filter(message => message.role === 'user'));
        const toolOutput = body.messages.some(message => message.role === 'tool');
        if (text.includes('connection_probe') && !toolOutput) {
          const tool = body.tools.find(item => item.function?.name.includes('connection_probe'));
          assert.ok(tool, 'tool verification must advertise the real MCP probe: ' + JSON.stringify(body.tools.map(item => item.function?.name)) + ' roles=' + body.messages.map(item => item.role).join(','));
          delta = { tool_calls: [{ index: 0, id: 'call-probe', type: 'function', function: { name: tool.function.name, arguments: '{}' } }] };
          finishReason = 'tool_calls';
        } else { delta = { content: toolOutput ? 'true' : 'MANA_RESPONSES_OK' }; finishReason = 'stop'; }
      } else { delta = { content: intent?.text || '正文截断在半句话' }; finishReason = intent ? 'stop' : 'length'; }
      wire.push({ phase, finishReason, toolOutput: body.messages.some(message => message.role === 'tool'), usedRotatedCredential: request.headers.authorization === 'Bearer fixture-rotated' });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { response.writeHead(500); response.end(error.message); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const model = require('../src/main/modelConfig');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const service = new CodexSessionService();
  let timer;
  try {
    const novel = await require('../src/main/store/novels').createNovel({ title: '截断测试', dir: path.join(temp, 'novel') });
    const history = await require('../src/main/store/chatHistory').createThread({ novelId: novel.id, title: '截断' });
    await model.saveCredential({ id: 'fixture', apiKey: 'fixture-only' });
    await model.saveConnection({ id: 'fixture', name: 'Fixture', credentialId: 'fixture', baseUrl: 'http://127.0.0.1:' + server.address().port,
      templateId: 'deepseek', auth: { mode: 'bearer' }, discovery: { status: 'manual' }, models: [{ id: 'deepseek-v4-flash', name: 'Fixture', capabilities: { reasoningEfforts: ['none'] } }] });
    const selection = { connectionId: 'fixture', modelId: 'deepseek-v4-flash', reasoningEffort: 'none' };
    await assert.rejects(model.setActive(selection), /验证/);
    for (const mode of ['responses', 'tools']) await service.verifyModel({ ...selection, mode });
    await model.setActive(selection);
    const firstRoute = await model.activeRoute();
    assert.equal(firstRoute.model.verification.credentialRevision, firstRoute.credentialRevision);
    assert.ok(wire.some(request => request.toolOutput), 'verification completed a real App Server → bridge → MCP → tool result loop');
    await model.saveCredential({ id: 'fixture', apiKey: 'fixture-rotated' });
    await assert.rejects(model.activeRoute(), /验证|配置/);
    await assert.rejects(model.setActive(selection), /验证/);
    const rotationBoundary = wire.length;
    for (const mode of ['responses', 'tools']) await service.verifyModel({ ...selection, mode });
    await model.setActive(selection);
    const currentRoute = await model.activeRoute();
    assert.ok(currentRoute.credentialRevision > firstRoute.credentialRevision);
    assert.equal(currentRoute.model.verification.credentialRevision, currentRoute.credentialRevision);
    const rotatedRequests = wire.slice(rotationBoundary);
    assert.ok(rotatedRequests.length >= 3 && rotatedRequests.some(request => request.toolOutput), 'rotation must complete fresh text and tool requests, not reuse an earlier probe');
    assert.ok(rotatedRequests.every(request => request.usedRotatedCredential), 'reverification actually used the rotated credential');
    phase = 'truncation';
    const terminal = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('native truncation timed out')), 40000);
      service.on('event', event => { if (event.runId==='truncated'&&['turn_completed', 'turn_failed', 'turn_interrupted'].includes(event.type)) resolve(event); });
    });
    const started=await service.startTurn({ novelId: novel.id, conversationId: history.id, runId: 'truncated', text: '写一章小说，保存到正文。' });
    assert.ok(started.turnId,'the direct dialogue starts before the provider terminal result');
    const event = await terminal;
    assert.notEqual(event.type, 'turn_completed', 'truncated provider output must not be a successful model turn');
    assert.equal((await service.getRunState({ runId: 'truncated' })).taskResult.goalVerified, false);
    assert.equal((await service.getRunState({ runId: 'truncated' })).preparationStage,undefined,'ordinary dialogue has no hidden candidate author');
    assert.equal((await service.getRunState({ runId: 'truncated' })).savedResources.length,0);
    assert.ok(wire.some(request => request.phase === 'truncation' && request.finishReason === 'length'), 'failure must reach actual truncated transport, not stop at configuration');
    assert.equal((await require('../src/main/store/novelData').listChapters(novel.dir)).length, 0, 'truncated writing cannot create a formal chapter');
    console.log('writing-native-truncation evidence: ' + JSON.stringify({ verificationRequests: wire.filter(request => request.phase === 'verification').length, toolResultRequests: wire.filter(request => request.phase === 'verification' && request.toolOutput).length, revisionChanged: currentRoute.credentialRevision > firstRoute.credentialRevision, terminal: event.type, truncatedRequests: wire.filter(request => request.phase === 'truncation' && request.finishReason === 'length').length, formalChapters: 0 }));
    console.log('writing-native-truncation: ok (' + event.type + ')');
  } finally { clearTimeout(timer); await service.dispose(); await new Promise(resolve => server.close(resolve)); await fs.rm(temp, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
