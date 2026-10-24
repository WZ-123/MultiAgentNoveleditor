'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chatCompletionAsResponses } = require('../src/main/codex-runtime/deepseekNoReasoningBridge');
const { readExistingDeepSeekKey } = require('../test/deepseek-live-provider-ui-e2e');
async function main() {
  process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT ||= path.join(process.env.HOME, 'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const apiKey = await readExistingDeepSeekKey();
  // A real provider token limit creates the boundary; no response substitution.
  const result = await chatCompletionAsResponses({ target: 'https://api.deepseek.com', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: {
    model: 'deepseek-v4-flash', reasoning: { effort: 'none' }, max_output_tokens: 1, tools: [],
    input: [{ type: 'message', role: 'user', content: '写一章两千字的悬疑小说正文，从主角踏入旧车站开始。' }],
  } });
  assert.equal(result.status, 200, 'real provider request must succeed at transport level');
  let text = ''; for await (const chunk of result.stream) text += chunk.toString();
  const events = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  const terminal = events.find(event => event.type === 'response.incomplete');
  assert.equal(terminal?.response.status, 'incomplete');
  assert.equal(terminal?.response.incomplete_details.reason, 'max_output_tokens');
  assert.ok(terminal.response.usage.output_tokens > 0);
  assert.ok(!events.some(event => event.type === 'response.completed'));
  const receipt = { at: new Date().toISOString(), target: 'https://api.deepseek.com', providerResponseInjected: false, requestedMaxOutputTokens: 1, status: terminal.response.status, reason: terminal.response.incomplete_details.reason, usage: terminal.response.usage, scope: 'real provider + production bridge; native writing persistence is checked separately by writing-native-truncation.test.js' };
  const out = path.resolve(process.env.MANA_LIVE_TRUNCATION_RECEIPT || 'artifacts/chat-chain-audit/truncation-credential-2026-10-20/live-truncation.json');
  await fs.mkdir(path.dirname(out), { recursive: true }); await fs.writeFile(out, JSON.stringify(receipt, null, 2) + '\n');
  console.log('deepseek-live-truncation: ok (real provider length → response.incomplete)');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
