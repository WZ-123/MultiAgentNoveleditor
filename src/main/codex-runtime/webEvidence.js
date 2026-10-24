'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// Read only this runtime's reported thread file. Never export reasoning or other
// conversations. Keep the tool-return text intact, including line labels.
async function readWebEvidence(manager, threadId) {
  const { thread } = await manager.request('thread/read', { threadId, includeTurns: false });
  if (thread?.id !== threadId || !thread.path) throw new Error('原生检索未提供当前会话的证据记录');
  const root = await fs.realpath(manager.codexHome);
  const file = await fs.realpath(thread.path);
  const relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('网页证据记录不属于当前运行环境');
  const events = (await fs.readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const session = events.find(event => event.type === 'session_meta');
  if (session?.payload?.id !== threadId) throw new Error('网页证据会话标识不匹配');
  const calls = new Map();
  const blocks = [];
  for (const event of events) {
    if (event.type !== 'response_item') continue;
    const item = event.payload;
    if (['custom_tool_call', 'function_call'].includes(item?.type)) {
      // Native code mode exposes web calls through exec. Its output remains
      // evidence, not proof of semantic support; Codex reviews that separately.
      if (['exec', 'functions.exec', 'web.run', 'web__run'].includes(item.name)) calls.set(item.call_id, item);
    } else if (['custom_tool_call_output', 'function_call_output'].includes(item?.type) && calls.has(item.call_id)) {
      const output = typeof item.output === 'string' ? [item.output] : (item.output || []).filter(block => ['input_text', 'text'].includes(block.type)).map(block => block.text);
      for (const text of output) {
        if (typeof text !== 'string' || !text) continue;
        blocks.push({ id: `web-${blocks.length}`, callId: item.call_id, text, sha256: crypto.createHash('sha256').update(text).digest('hex') });
      }
    }
  }
  if (!blocks.length) throw new Error('未取得原生网页工具返回的正文依据');
  return { threadId, blocks };
}
module.exports = { readWebEvidence };
