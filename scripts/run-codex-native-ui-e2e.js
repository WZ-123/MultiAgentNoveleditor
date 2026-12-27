'use strict';

const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeResponsesServer } = require('../test/fixtures/fake-responses-server');

const ROOT = path.resolve(__dirname, '..');
const evidenceDir = process.env.MANA_NATIVE_UI_EVIDENCE_DIR ? path.resolve(process.env.MANA_NATIVE_UI_EVIDENCE_DIR) : path.join(ROOT, 'qa-screenshots');
const NATIVE_TARGET = `${process.platform}-${process.arch}`;
const REQUIRED_PHASE_CAPTURES = Object.freeze({
  '1': Object.freeze([
    'codex-native-approved-write.png',
    'codex-native-rejected-write.png',
    'chat-chain-partial-save-stopped.png',
    'mixed-asset-before.png',
    'mixed-asset-after.png',
    'mixed-chapter-diff.png',
    'mixed-approval-receipt.png',
    'task-completion-continued.png',
  ]),
  '2': Object.freeze(['codex-native-restart-resume.png']),
});
const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-native-ui-'));
const chapterName = 'chapter-001.md';
const initial = '她感到一种难以言喻的疲惫。';
const revised = '她很疲惫。';
const continuousScenes = [
  { fileName: 'chapter-002.md', content: '# 第二章 雨门\n\n雨声停在门外。林澈推开门，确认灯下的人已经等他很久。' },
  { fileName: 'chapter-003.md', content: '# 第三章 回声\n\n长廊尽头压着一封旧信。林澈没有拆开，只把钥匙放到信旁，身后的脚步也在此刻停住。' },
  { fileName: 'chapter-004.md', content: '# 第四章 天亮\n\n晨光越过窗棂。林澈合上册子，替空屋熄灯，随后走进刚刚醒来的街市。' },
];

function electronBinary() {
  if (process.platform === 'darwin') return path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  if (process.platform === 'win32') return path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  return path.join(ROOT, 'node_modules/electron/dist/electron');
}
async function validateCapture(name) {
  const png = await fsp.readFile(path.join(evidenceDir, name));
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(png.length >= 24 && png.subarray(0, 8).equals(signature), `${name} is not a PNG capture`);
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR', `${name} has no leading IHDR`);
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, `${name} has empty IHDR dimensions`);
}

function verifyRestartEvidence(first, second) {
  for (const [receipt, requestText, responseText] of [
    [first, '任务状态重启：最终目标5000字', '重启前保留未完成目标。'],
    [second, '重启后继续刚才的对话', '重启后已从原生 thread 继续对话。'],
  ]) {
    assert.ok(receipt.restartBinding?.conversationId && receipt.restartBinding.threadId, 'receipt lacks a native conversation binding');
    assert.ok(receipt.restartRun?.runId && receipt.restartRun.turnId, 'receipt lacks a completed native run and turn');
    assert.equal(receipt.restartRun.conversationId, receipt.restartBinding.conversationId, 'run conversation differs from its binding');
    assert.equal(receipt.restartRun.threadId, receipt.restartBinding.threadId, 'run thread differs from its binding');
    assert.equal(receipt.restartRun.requestText, requestText, 'receipt contains the wrong request');
    assert.equal(typeof receipt.restartRun.responseText, 'string', 'receipt lacks the persisted response');
    assert.ok(receipt.restartRun.responseText.includes(responseText), 'receipt contains the wrong response');
  }
  assert.equal(second.restartBinding.conversationId, first.restartBinding.conversationId, 'cold restart changed conversation');
  assert.equal(second.restartBinding.threadId, first.restartBinding.threadId, 'cold restart changed native thread');
  assert.notEqual(second.restartRun.runId, first.restartRun.runId, 'cold restart reused the prior run');
  assert.notEqual(second.restartRun.turnId, first.restartRun.turnId, 'cold restart reused the prior native turn');
  assert.equal(second.nativeThreadIdentityPreserved, true, 'cold restart identity was not proved by the renderer');
}

async function launch(env) {
  const phase = env.MANA_CODEX_UI_PHASE;
  const expectedCaptures = REQUIRED_PHASE_CAPTURES[phase];
  assert.ok(expectedCaptures, `no required capture mapping for phase ${phase}`);
  const completionFile = path.join(userDataRoot, `ui-phase-${phase}-completed.json`);
  await fsp.mkdir(evidenceDir, { recursive: true });
  await Promise.all([completionFile, ...expectedCaptures.map((name) => path.join(evidenceDir, name))].map((file) => fsp.rm(file, { force: true })));
  return new Promise((resolve, reject) => {
    const child = spawn(electronBinary(), ['.', '--test-codex-native-ui', '--mute-audio'], { cwd: ROOT, env: { ...process.env, ...env, MANA_NATIVE_UI_COMPLETION_FILE: completionFile, MANA_DISABLE_AUDIO: '1', ELECTRON_RUN_AS_NODE: undefined }, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', async (code) => {
      if (code !== 0) return reject(new Error(`Codex native UI phase failed with exit ${code}`));
      try {
        const completion = JSON.parse(await fsp.readFile(completionFile, 'utf8'));
        assert.equal(completion.phase, phase, 'completion receipt phase mismatch');
        assert.equal(completion.passed, true, 'completion receipt did not pass');
        assert.equal(completion.nativeTarget, NATIVE_TARGET, 'completion receipt native target mismatch');
        assert.ok(Array.isArray(completion.captures), 'completion receipt has no capture list');
        for (const name of expectedCaptures) {
          assert.ok(completion.captures.includes(name), `completion receipt is missing required capture ${name}`);
          await validateCapture(name);
        }
        resolve(completion);
      } catch (error) {
        reject(new Error(`Codex native UI phase ${phase} exited without completed assertions: ${error.message}`));
      }
    });
  });
}

async function run() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--release');
  if (unknown.length) throw new Error(`Unknown codex-native-ui-e2e argument(s): ${unknown.join(', ')}`);
  const releaseOnly = args.includes('--release');
  await fsp.rm(userDataRoot, { recursive: true, force: true });
  await Promise.all([1, 2].map((phase) => fsp.rm(path.join(evidenceDir, `phase-${phase}-completed.json`), { force: true })));
  process.env.MANA_USER_DATA_ROOT = userDataRoot;
  const { jsonObjects, matchesNativeToolFailure, nativeToolFailure } = require('../test/fixtures/roleplay-provider');
  const semanticTaskCases = require('../test/fixtures/semantic-task-cases.json');
  const tool = (toolName, args = {}) => ({ namespace: 'mcp__novel_tools', toolName, arguments: args });
  const read = (resourceRef, mode) => tool('read_novel_resource', { resourceRef, ...(mode ? { mode } : {}) });
  const step = (response, options = {}) => ({ response, ...options });
  const applyPrepared = () => step((body) => {
    const prepared = jsonObjects(recentOutput(body) || {}).filter(value => value.preparedOnly && typeof value.patch === 'string').at(-1);
    if (!prepared) throw new Error('prepare_novel_patch did not return an actual reviewed patch');
    return { customToolName: 'apply_patch', input: prepared.patch };
  });
  const recentOutput = (body) => (Array.isArray(body.input) ? body.input : []).findLast(item => ['function_call_output', 'custom_tool_call_output'].includes(item?.type));
  function recentFailure(body) {
    const item = recentOutput(body);
    if (!item) return { code: 'missing_tool_output', message: 'The native turn returned no output for its preceding tool call.' };
    return nativeToolFailure(item);
  }
  function assertToolSucceeded(body) {
    const failure = recentFailure(body);
    if (failure) throw new Error(`Native MCP step failed (${failure.code}): ${failure.message}`);
  }
  function assertExpectedFailure(body, expectedCode) {
    const item = recentOutput(body);
    const failure = recentFailure(body);
    if (!matchesNativeToolFailure(item, expectedCode)) {
      const received = failure ? `${failure.code}: ${failure.message}` : JSON.stringify(item || {});
      throw new Error(`Expected native declaration failure ${expectedCode}, received: ${received}`);
    }
  }
  function assertReadback(body, expected) {
    const output = recentOutput(body);
    const objects = jsonObjects(output || {});
    const reads = objects.filter(value => value.resourceRef === expected.resourceRef);
    if (expected.content == null) {
      if (!reads.length && !JSON.stringify(output || {}).includes(expected.resourceRef)) throw new Error(`No actual readback was returned for ${expected.resourceRef}`);
      return;
    }
    const actual = reads.filter(value => value.mode === 'content' && typeof value.content === 'string').at(-1);
    if (!actual || actual.content !== expected.content) throw new Error(`Readback mismatch for ${expected.resourceRef}: ${JSON.stringify(actual)}`);
  }
  function currentUser(inputs) {
    for (let index = inputs.length - 1; index >= 0; index -= 1) {
      const item = inputs[index];
      if (item?.role !== 'user') continue;
      const text = (Array.isArray(item.content) ? item.content : [])
        .filter((part) => part?.type === 'input_text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('');
      if (/^\s*<(?:skill|environment_context)(?:\s|>)/.test(text)) continue;
      const key = item.id ? `id:${item.id}` : `${index}:${JSON.stringify(item)}`;
      return { index, item, text, key };
    }
    return null;
  }
  function continuationPayload(body, userIndex) {
    return jsonObjects((body.input || []).slice(0, userIndex + 1)).filter(value => typeof value?.sourceRunId === 'string' && (Array.isArray(value.unmet) || Array.isArray(value.savedResources))).at(-1) || null;
  }
  function continuationSource(body, userIndex) {
    const source = continuationPayload(body, userIndex)?.sourceRunId;
    if (!source) throw new Error('The actual continuation payload did not expose its sourceRunId');
    return source;
  }
  function declaration(requirements, body, user, continuing = false) {
    return tool('declare_task_requirements', { requirements, ...(continuing ? { continueFromRunId: continuationSource(body, user.index) } : {}) });
  }
  const chapterBytes = (content) => content.endsWith('\n') ? content : `${content}\n`;
  function writePlan({ body, user, requirements, continuing = false, resourceRef, change, newResource = false, readbackContent, before = [], text = '已按批准结果保存并读回。' }) {
    return [
      ...before,
      ...(requirements ? [step(declaration(requirements, body, user, continuing))] : []),
      step(read(resourceRef, newResource ? 'metadata' : undefined)),
      step(tool('prepare_novel_patch', { changes: [change] })),
      applyPrepared(),
      step(read(resourceRef), { readback: { resourceRef, ...(readbackContent == null ? {} : { content: readbackContent }) } }),
      { text },
    ];
  }
  function buildPlan(user, body) {
    const text = user.text;
    const continuing = text.includes('继续未完成任务');
    const continuation = continuing ? continuationPayload(body, user.index) : null;
    if (continuing && !continuation) throw new Error('The active continuation did not expose its actual taskContinuation payload');
    const continuedResourceRefs = new Set((continuation?.savedResources || []).map(resource => resource?.resourceRef).filter(Boolean));
    if (text.includes('连续创作三个完整场景')) {
      const resourceRefs = continuousScenes.map(scene => `chapter:${scene.fileName}`);
      const steps = [step(declaration({ operation: 'write', writingMode: 'continuous', savePolicy: 'project', targetResourceRefs: resourceRefs, wordCountScope: 'new_writing' }, body, user))];
      for (const scene of continuousScenes) {
        const resourceRef = `chapter:${scene.fileName}`;
        const content = chapterBytes(scene.content);
        steps.push(
          step(read(resourceRef, 'metadata')),
          step(tool('prepare_novel_patch', { changes: [{ resourceRef, content }] })),
          applyPrepared(),
          step(read(resourceRef), { readback: { resourceRef, content } }),
        );
      }
      steps.push({ text: '三个场景均已逐章提交并完成实际读回。' });
      return steps;
    }
    if (text.includes('人物卡修改')) {
      const resourceRef = 'character:qa-person';
      return writePlan({ body, user, resourceRef, newResource: true,
        requirements: null,
        change: { resourceRef, content: `${JSON.stringify({ id: 'qa-person', name: '验收角色', personality: '谨慎' })}\n` },
        text: '人物卡已按批准结果保存并读回。' });
    }
    if (text.startsWith('精确纠错记忆：')) {
      const memoryCorrectionCase = semanticTaskCases[text];
      assert(memoryCorrectionCase, `Unscripted memory-correction request: ${text}`);
      const resourceRef = memoryCorrectionCase.targetResourceRefs[0];
      const correctedFacts = [{ id: 'original-fact', summary: '午夜' }, { id: 'keep-fact', summary: '保留条目' }];
      const steps = writePlan({ body, user, resourceRef,
        requirements: { ...memoryCorrectionCase, writingMode: 'none', savePolicy: 'project' },
        change: { resourceRef, replacements: [{ oldText: '"summary": "错误时刻"', newText: '"summary": "午夜"', all: false }] },
        text: '原始记忆纠错已保存、读回并审查。' });
      steps.splice(steps.length - 1, 0, step(body => {
        const read = jsonObjects(recentOutput(body) || {}).findLast(x => x.resourceRef===resourceRef && x.mode==='content' && typeof x.content==='string');
        assert(read, 'missing real memory content readback');
        const memory = JSON.parse(read.content);
        assert.equal(memory.characterId, 'qa-person');
        assert.deepEqual(memory.factsKnown, correctedFacts);
        return tool('check_writing_task', { report: { coveredResourceRefs: [resourceRef], issues: [] } });
      }));
      return steps;
    }
    if (text.includes('人物卡更新')) {
      const resourceRef = 'character:qa-person';
      return writePlan({ body, user, resourceRef,
        requirements: { operation: 'edit', writingMode: 'none', savePolicy: 'project', targetResourceRefs: [resourceRef] },
        change: { resourceRef, replacements: [{ oldText: '"personality": "谨慎"', newText: '"personality": "果断"', all: false }] },
        text: '已有人物卡更新已保存并读回。' });
    }
    if (text.includes('资料页世界观修改') || text.includes('世界观脏稿冲突')) {
      const resourceRef = 'world:lore';
      const dirty = text.includes('世界观脏稿冲突');
      return writePlan({ body, user, resourceRef,
        requirements: { operation: 'edit', writingMode: 'none', savePolicy: 'project', targetResourceRefs: [resourceRef] },
        change: { resourceRef, replacements: [{ oldText: dirty ? '群山城邦。' : '沿海城邦。', newText: dirty ? '沙漠城邦。' : '群山城邦。', all: false }] },
        text: '世界观修改已保存并读回。' });
    }
    if (text.startsWith('混合修改：')) {
      const requirements = semanticTaskCases[text];
      const [asset, chapter] = requirements.targetResourceRefs;
      const content = chapterBytes('林澈收好青铜钥匙。');
      return [
        step(declaration(requirements, body, user)),
        step(read(asset)), step(read(chapter)),
        step(tool('prepare_novel_patch', { changes: [
          { resourceRef: asset, content: JSON.stringify({ id: 'a', name: '青铜钥匙' }) },
          { resourceRef: chapter, content },
        ] })),
        applyPrepared(),
        step(read(asset), { readback: { resourceRef: asset } }),
        step(read(chapter), { readback: { resourceRef: chapter, content } }),
        { text: '钥匙和章节已按同一次批准保存并读回。' },
      ];
    }
    if (text.includes('保存后停止')) {
      const resourceRef = 'chapter:chapter-005.md';
      const content = chapterBytes('已经正式保存的第一处。');
      return writePlan({ body, user, resourceRef, newResource: true, readbackContent: content,
        requirements: { operation: 'write', writingMode: 'ordinary', savePolicy: 'project', targetResourceRefs: [resourceRef], wordCountScope: 'new_writing' },
        change: { resourceRef, content }, text: '第一处已保存，正在继续第二处。' });
    }
    if (text.includes('重写选中文本') || text.includes('在光标处续写小说正文')) {
      const resourceRef = 'chapter:chapter-006.md';
      const inserting = text.includes('在光标处续写小说正文');
      const content = inserting ? '甲丁新增丙。\n' : '甲丁丙。\n';
      return writePlan({ body, user, resourceRef, readbackContent: content,
        requirements: { operation: 'edit', writingMode: 'ordinary', savePolicy: 'project', targetResourceRefs: [resourceRef] },
        change: { resourceRef, content }, text: '明确范围编辑已保存并读回。' });
    }
    if (text.includes('拒绝测试：提议再次覆盖当前章节') || text.includes('去 AI 味：对当前章节做最小改写')) {
      const resourceRef = `chapter:${chapterName}`;
      const rejecting = text.includes('拒绝测试：');
      const original = rejecting ? revised : initial;
      const candidate = rejecting ? '她转身离开。' : revised;
      const content = chapterBytes(candidate);
      return writePlan({ body, user, resourceRef, readbackContent: content,
        before: [
          step(tool('scan_de_ai_patterns', { resourceRef })),
          step(tool('check_de_ai_minimality', { original, candidate, guidance: '只删除套话' })),
        ],
        requirements: { operation: 'edit', writingMode: 'de_ai', savePolicy: 'project', targetResourceRefs: [resourceRef] },
        change: { resourceRef, content: candidate }, text: '最小改写已按批准结果保存并读回。' });
    }
    if (text.includes('任务新章范围验收') || (continuing && continuedResourceRefs.has('chapter:chapter-008.md'))) {
      const resourceRef = 'chapter:chapter-008.md';
      const requirements = continuing ? null : { operation: 'write', writingMode: 'ordinary', savePolicy: 'project', targetResourceRefs: [resourceRef], minBodyCjk: 1000, maxBodyCjk: 1000, wordCountScope: 'new_writing' };
      const content = continuing ? `${'新'.repeat(100)}\n${'续'.repeat(900)}\n` : `${'新'.repeat(100)}\n`;
      return writePlan({ body, user, requirements, continuing, resourceRef, newResource: !continuing, readbackContent: content,
        change: { resourceRef, content }, text: '新章任务已按实际保存结果结算。' });
    }
    if (text.includes('任务状态验收') || (continuing && continuedResourceRefs.has('chapter:chapter-007.md') && !text.includes('任务状态重启'))) {
      const resourceRef = 'chapter:chapter-007.md';
      const requirements = continuing ? null : { operation: 'write', writingMode: 'ordinary', savePolicy: 'project', targetResourceRefs: [resourceRef], minBodyCjk: 1000, maxBodyCjk: 1200, wordCountScope: 'new_writing' };
      const content = continuing ? `灯亮在雨中的小院。\n${'山'.repeat(1000)}\n` : '灯亮在雨中的小院。\n';
      return writePlan({ body, user, requirements, continuing, resourceRef, newResource: !continuing, readbackContent: content,
        change: { resourceRef, content }, text: '任务已按实际保存与字数证据结算。' });
    }
    if (text.includes('任务阅读验收')) {
      const resourceRef = 'chapter:chapter-007.md';
      return [
        step(declaration({ operation: 'read', savePolicy: 'read_only', targetResourceRefs: [resourceRef], requiredReadResourceRefs: [resourceRef] }, body, user)),
        step(read(resourceRef)),
        { text: '读取章节已完成。' },
      ];
    }
    if (text.includes('任务审校验收')) {
      const resourceRef = 'chapter:chapter-007.md';
      return [
        step(declaration({ operation: 'review', savePolicy: 'read_only', targetResourceRefs: [resourceRef], reviewRequired: true, reviewScope: 'target_resources', reviewTargetResourceRefs: [resourceRef] }, body, user)),
        step(read(resourceRef)),
        step(tool('check_writing_task', {})),
        { text: '审校报告已生成。' },
      ];
    }
    if (text.includes('任务状态重启')) {
      const requirements = { operation: 'write', writingMode: 'ordinary', savePolicy: 'project', minBodyCjk: 5000, maxBodyCjk: 5000, wordCountScope: 'whole_novel', ...(continuing ? { preserveOriginalMemories: true } : {}) };
      if (continuing) return [
        step(declaration(requirements, body, user, true), { expectError: 'memory_baseline_unavailable' }),
        { text: '原任务缺少开始时的记忆快照，无法按原约束继续；未执行任何写入。' },
      ];
      return [step(declaration(requirements, body, user)), { text: '重启前保留未完成目标。' }];
    }
    if (text.includes('缓慢回答停止测试')) return [{ text: '停止后应保留这段已显示文字。', delayAfterDeltaMs: 8000 }];
    if (text.includes('重启后继续刚才的对话')) return [{ text: '重启后已从原生 thread 继续对话。' }];
    if (text.includes('乙项目问答')) return [{ text: '乙项目独立回答。' }];
    if (text.includes('普通问答：说明当前执行链')) return [{ text: '原生 Codex 问答已完成。' }];
    return [{ text: '原生 Codex 测试完成。' }];
  }
  const activeTurns = new Map();
  const fake = await createFakeResponsesServer({
    respond(body) {
      const inputs = Array.isArray(body.input) ? body.input : [];
      const user = currentUser(inputs);
      const currentText = user?.text || '';
      if (currentText.includes('Reply with exactly: MANA_RESPONSES_OK')) return { text: 'MANA_RESPONSES_OK' };
      if (currentText.includes('Call the connection_probe tool exactly once')) return recentOutput(body)
        ? { text: 'true' } : tool('connection_probe', {});
      if (!user) return { text: '原生 Codex 测试完成。' };
      const turnKey = JSON.stringify([typeof body.prompt_cache_key === 'string' ? body.prompt_cache_key : null, user.key]);
      let turn = activeTurns.get(turnKey);
      if (!turn) {
        turn = { steps: buildPlan(user, body), index: 0, awaitingOutput: false, finished: false, finalResponse: null, expectedError: null, pendingReadback: null };
        activeTurns.set(turnKey, turn);
      }
      if (turn.finished) return turn.finalResponse;
      if (turn.awaitingOutput) {
        if (turn.expectedError) assertExpectedFailure(body, turn.expectedError);
        else assertToolSucceeded(body);
        if (turn.pendingReadback) assertReadback(body, turn.pendingReadback);
      }
      turn.awaitingOutput = false;
      turn.expectedError = null;
      turn.pendingReadback = null;
      const item = turn.steps[turn.index++];
      if (!item) throw new Error(`Synthetic native plan exhausted for current user turn: ${user.text}`);
      const responseFactory = typeof item === 'function' ? item : item.response || item;
      const selected = typeof responseFactory === 'function' ? responseFactory(body) : responseFactory;
      if (!selected || typeof selected !== 'object') throw new Error('Synthetic native plan returned an invalid response');
      turn.awaitingOutput = Boolean(selected.toolName || selected.customToolName);
      turn.expectedError = turn.awaitingOutput ? item.expectError || null : null;
      turn.pendingReadback = turn.awaitingOutput ? item.readback || null : null;
      turn.finished = !turn.awaitingOutput && typeof selected.text === 'string';
      if (turn.finished) turn.finalResponse = selected;
      if (selected.text === '第一处已保存，正在继续第二处。') selected.delayAfterDeltaMs = 8000;
      return selected;
    },
  });
  try {
    const modelConfig = require('../src/main/modelConfig');
    const appConfig = require('../src/main/store/appConfig');
    const novels = require('../src/main/store/novels');
    const novelData = require('../src/main/store/novelData');
    const novel = await novels.createNovel({ title: 'Codex 原生验收', dir: path.join(userDataRoot, 'qa-novel') });
    await novelData.writeChapterWithMeta(novel.dir, chapterName, initial, {}, { baseContent: '' });
    await novelData.writeChapterWithMeta(novel.dir, 'chapter-006.md', '甲乙丙。\n', {}, { baseContent: '' });
    await novelData.upsertAsset(novel.dir, {
      id: 'a', name: '旧钥匙', extension: { origin: '钟楼' },
      grantedTo: [{ charId: 'lin', note: '交给林澈' }],
    });
    await novelData.writeWorld(novel.dir, { lore: '沿海城邦。\n' });
    await appConfig.save({ lastNovelId: novel.id, lastNovelDir: novel.dir, feishuSync: { enabled: false } });
    await modelConfig.saveCredential({ id: 'fixture-key', name: 'Fixture Key', apiKey: 'fixture-secret' });
    await modelConfig.saveConnection({ id: 'fixture', name: 'QA Responses', credentialId: 'fixture-key', baseUrl: fake.origin, templateId: 'deepseek', auth: { mode: 'bearer' }, discovery:{status:'manual'}, models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash fixture' }] });
    const selection={connectionId:'fixture',modelId:'deepseek-v4-flash',reasoningEffort:null};
    await assert.rejects(modelConfig.setActive(selection),/验证/);
    const verifier=new (require('../src/main/codex-runtime/codexSessionService').CodexSessionService)();
    try { for(const mode of ['responses','tools'])await verifier.verifyModel({...selection,mode}); }
    finally { await verifier.dispose(); }
    await modelConfig.setActive(selection);
    const secondNovel = await novels.createNovel({ title: '链路隔离乙', dir: path.join(userDataRoot, 'qa-novel-b') });
    const common = { MANA_USER_DATA_ROOT: userDataRoot, MANA_UI_NOVEL_ID: novel.id, MANA_UI_SECOND_NOVEL_ID: secondNovel.id, MANA_UI_CHAPTER_NAME: chapterName, MANA_CODEX_UI_PROFILE: releaseOnly ? 'release' : 'full', MANA_AUTOMATED_TEST: '1', NODE_ENV: 'production' };
    const phaseOne = await launch({ ...common, MANA_CODEX_UI_PHASE: '1' });
    await fsp.copyFile(path.join(userDataRoot, 'ui-phase-1-completed.json'), path.join(evidenceDir, 'phase-1-completed.json'));
    console.log('codex-native-ui-e2e: phase 1 complete');
    const phaseTwo = await launch({ ...common, MANA_CODEX_UI_PHASE: '2' });
    verifyRestartEvidence(phaseOne, phaseTwo);
    await fsp.copyFile(path.join(userDataRoot, 'ui-phase-2-completed.json'), path.join(evidenceDir, 'phase-2-completed.json'));
    console.log('codex-native-ui-e2e: phase 2 complete');
    if (fake.requests.length < 4) throw new Error(`Expected multiple Responses tool-loop calls, got ${fake.requests.length}`);
    console.log('codex-native-ui-e2e: ok');
  } finally { await fake.close(); await fsp.rm(userDataRoot,{recursive:true,force:true}); }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
