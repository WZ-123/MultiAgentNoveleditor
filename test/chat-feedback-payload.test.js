import assert from 'node:assert/strict';
import { buildQuickFeedbackPayload } from '../src/domain/chatFeedbackPayload.mjs';

function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message || err}`);
    process.exitCode = 1;
  }
}

test('CFP1_context_mode_includes_recent_tool_calls_and_checkpoint', () => {
  const payload = buildQuickFeedbackPayload({
    issueTitle: 'AI 改错位置',
    actualBehavior: '改到了上一句',
    expectedBehavior: '只改选中句',
    reproductionSteps: '打开章节\n选中句子\n发送提示词',
    reproMode: 'always',
    severity: 'high',
    includeLogs: true,
    currentNovelId: 'novel-1',
    editorContext: {
      type: 'chapter',
      chapterId: 'chapter-001.md',
      title: '第一章',
      selectedText: '原句',
      selectionStart: 12,
      selectionEnd: 14,
      content: '这是一段正文',
    },
    activeThread: { id: 'thread-1', title: '测试线程', novelId: 'novel-1', updatedAt: '2026-05-15T00:00:00.000Z' },
    messages: [
      { id: 'm1', role: 'user', text: '请改写', timestamp: 1 },
      {
        id: 'tool-1',
        role: 'tool',
        name: 'replace_selected_text',
        status: 'done',
        result: JSON.stringify({
          message: '已替换当前章节中的 2 个字符',
          checkpoint: {
            kind: 'chapter',
            source: 'replace_selected_text',
            novelId: 'novel-1',
            chapterName: 'chapter-001.md',
            label: '第一章',
            beforeContent: '旧',
            afterContent: '新',
            restoreMode: 'write',
          },
          changedFiles: [{
            kind: 'chapter',
            novelId: 'novel-1',
            chapterName: 'chapter-001.md',
            label: '第一章',
            beforeContent: '旧',
            afterContent: '新',
            restoreMode: 'write',
          }],
        }),
        timestamp: 2,
      },
    ],
    status: 'idle',
    uiError: 'Frontend action failed',
    runtimeDriver: 'direct-api',
    providerType: 'anthropic',
    model: 'claude-sonnet',
    recentRendererLogs: [
      { timestamp: '2026-05-15T00:00:01.000Z', level: 'warn', source: 'renderer-console', message: 'warn message' },
      { timestamp: '2026-05-15T00:00:02.000Z', level: 'error', source: 'window-error', message: 'renderer boom' },
    ],
    includeScreenshot: true,
  });

  assert.equal(payload.userInput.feedbackMode, 'context-with-logs');
  assert.equal(payload.chatContext.activeThread.id, 'thread-1');
  assert.equal(payload.chatContext.recentToolCalls.length, 1);
  assert.equal(payload.changeContext.latestCheckpoint.chapterName, 'chapter-001.md');
  assert.equal(payload.changeContext.latestChangedFiles.length, 1);
  assert.equal(payload.errors.latestUiError, 'Frontend action failed');
  assert.equal(payload.errors.latestRendererError.message, 'renderer boom');
  assert.equal(payload.recentLogs.renderer.length, 2);
  assert.equal(payload.attachments[0].kind, 'window-screenshot');
});

test('CFP2_opinion_mode_omits_logs_and_sensitive_context', () => {
  const payload = buildQuickFeedbackPayload({
    issueTitle: '建议优化',
    actualBehavior: '想要更顺手的按钮',
    includeLogs: false,
    messages: [{ id: 'm1', role: 'user', text: 'hello', timestamp: 1 }],
    editorContext: { type: 'chapter', selectedText: '秘密', content: '整章正文' },
    status: 'idle',
  });

  assert.equal(payload.userInput.feedbackMode, 'opinion-only');
  assert.equal(payload.chatContext.recentMessages.length, 0);
  assert.equal(payload.changeContext.latestCheckpoint, null);
  assert.equal(payload.editorContext.selectionText, '');
  assert.equal(payload.editorContext.contentExcerpt, '');
  assert.equal(payload.recentLogs.renderer.length, 0);
  assert.equal(payload.attachments.length, 0);
});
test('CFP3_default_omits_tool_inputs_results_and_body_even_with_screenshot', () => {
  const payload = buildQuickFeedbackPayload({
    messages: [{ role: 'tool', input: { content: 'PRIVATE_TOOL' }, result: 'PRIVATE_RESULT' },
      { role: 'assistant', text: 'PRIVATE_CHAT', toolCalls: [{ type: 'fileChange', diff: 'PRIVATE_DIFF' }] }],
    editorContext: { content: 'PRIVATE_BODY', selectedText: 'PRIVATE_SELECTION' },
    includeScreenshot: true,
  });
  assert.ok(!JSON.stringify(payload).includes('PRIVATE_'));
  assert.deepEqual(payload.chatContext.recentToolCalls, []);
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.userInput.feedbackMode, 'opinion-only');
});

test('CFP4_context_mode_bounds_messages_and_includes_native_tool_records', () => {
  const payload = buildQuickFeedbackPayload({ includeLogs: true,
    messages: Array.from({ length: 20 }, (_, index) => ({ role: 'assistant', text: 'x'.repeat(900), id: `m${index}`,
      toolCalls: [{ type: 'fileChange', diff: 'patch', id: `t${index}` }] })),
  });
  assert.equal(payload.chatContext.recentMessages.length, 8);
  assert.equal(payload.chatContext.recentToolCalls.length, 6);
  assert.equal(payload.chatContext.recentToolCalls[5].name, 'fileChange');
  assert.ok(payload.chatContext.recentMessages.every(message => message.text.length <= 503));
});

test('CFP6_native_reasoning_and_structured_diagnostics_never_leak', () => {
  const secret = 'CFP5_PRIVATE_NATIVE_REASONING_9f3a';
  const item = {id:'reasoning-1', type:'reasoning', summary:[{type:'summary_text', text:secret}]};
  const error = new Error(JSON.stringify(item));
  error.stack = 'Error: '+JSON.stringify(item)+'\n    at runtime';
  const safeDelta = 'CFP5_SAFE_AGENT_DELTA';
  const plainText = 'CFP5_SAFE_PLAIN_TEXT';
  const publicStack = 'Error: '+JSON.stringify({error:'public-stack-fixture'})+'\n    at synthetic.js:1:1';
  const publicWarning = 'CFP6_PUBLIC_WARNING';
  const nativeWarning = 'CFP6_NATIVE_WARNING';
  const values = [
    item, {item}, [item],
    {method:'turn/completed', params:{turn:{items:[item]}}},
    {method:'item/reasoning/summaryTextDelta', params:{itemId:item.id, delta:secret}},
    {type:'response.reasoning_text.done', item_id:item.id, text:secret},
    'native event '+JSON.stringify(item)+' more',
    '[codex] '+JSON.stringify({item}).slice(0,-1),
    error.stack,
    publicStack,
    {method:'item/agentMessage/delta', params:{itemId:'message-1', delta:safeDelta}},
    plainText,
  ];
  const logs = values.map(v => ({source:'renderer-console', level:'error', message:typeof v==='string'?v:JSON.stringify(v)}));
  logs.push(
    {source:'renderer-console', level:'warn', message:publicWarning},
    {source:'native', level:'warn', message:nativeWarning},
  );
  const payload = buildQuickFeedbackPayload({includeLogs:true, recentRendererLogs:logs, uiError:JSON.stringify({item})});
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes(secret), 'private reasoning must not leak anywhere');
  assert.ok(serialized.includes(safeDelta), 'safe agent deltas must survive');
  assert.ok(serialized.includes(plainText), 'ordinary diagnostics must survive');
  assert.ok(serialized.includes('public-stack-fixture'), 'ordinary structured error stacks must survive');
  assert.ok(serialized.includes('at synthetic.js:1:1'), 'ordinary error stack frames must survive');
  assert.ok(serialized.includes(publicWarning), 'public warnings must survive');
  assert.ok(serialized.includes(nativeWarning), 'native warnings must survive');
});

test('CFP5_native_reasoning_and_structured_diagnostics_never_leak', () => {
  const marker = 'PRIVATE_REASONING_MARKER';
  const item = {
    type: 'reasoning', id: 'p', content: [{ type: 'text', text: marker }],
    summary: [{ type: 'summary_text', text: marker }], encrypted_content: marker,
  };
  const prose = '作者原文里的 reasoning 一词必须按普通正文保留。';
  const commentary = '我会先读取章节，再说明可修改的位置。';
  const tool = { type: 'toolCall', id: 'native-tool-1', name: 'read_chapter', input: { chapterName: 'chapter-001.md' } };
  const log = (timestamp, message, level = 'error') => ({ timestamp, level, source: 'renderer-console', message });
  const input = {
    issueTitle: '原生诊断信息脱敏', status: 'idle',
    messages: [
      { id: 'author-1', role: 'user', text: prose, timestamp: 1 },
      { id: 'assistant-1', role: 'assistant', text: commentary, timestamp: 2, toolCalls: [item, tool] },
    ],
    recentRendererLogs: [
      log('2026-05-15T00:00:01.000Z', 'renderer warning retained', 'warn'),
      log('2026-05-15T00:00:02.000Z', JSON.stringify(item)),
      log('2026-05-15T00:00:03.000Z', JSON.stringify({ method: 'item/completed', params: { item } })),
    ],
  };
  const withLogs = buildQuickFeedbackPayload({ ...input, includeLogs: true });
  assert.ok(!JSON.stringify(withLogs).includes(marker));
  assert.ok(withLogs.errors.latestRendererError?.message);
  assert.ok(!withLogs.errors.latestRendererError.message.includes(marker));
  assert.ok(withLogs.chatContext.recentMessages.some(message => message.text === prose));
  assert.ok(withLogs.chatContext.recentMessages.some(message => message.text === commentary));
  assert.ok(withLogs.chatContext.recentToolCalls.some(call => call.name === 'read_chapter'));
  assert.ok(withLogs.recentLogs.renderer.some(entry => entry.message === 'renderer warning retained'));
  const withoutLogs = buildQuickFeedbackPayload({ ...input, includeLogs: false });
  assert.ok(!JSON.stringify(withoutLogs).includes(marker) && withoutLogs.recentLogs.renderer.length === 0);
});
