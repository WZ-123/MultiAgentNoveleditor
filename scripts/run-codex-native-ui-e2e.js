'use strict';

const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeResponsesServer, requestInputText } = require('../test/fixtures/fake-responses-server');

const ROOT = path.resolve(__dirname, '..');
const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-native-ui-'));
const chapterName = 'chapter-001.md';
const initial = '她感到一种难以言喻的疲惫。';
const revised = '她很疲惫。';
const continuousScenes = [
  { fileName: 'chapter-002.md', content: '# 第二章 雨门\n\n雨声停在门外。林澈推开门，确认灯下的人已经等他很久。' },
  { fileName: 'chapter-003.md', content: '# 第三章 回声\n\n长廊尽头压着一封旧信。林澈没有拆开，只把钥匙放到信旁，身后的脚步也在此刻停住。' },
  { fileName: 'chapter-004.md', content: '# 第四章 天亮\n\n晨光越过窗棂。林澈合上册子，替空屋熄灯，随后走进刚刚醒来的街市。' },
];

function addChapterPatch(scene) {
  return `*** Begin Patch\n*** Add File: chapters/${scene.fileName}\n${scene.content.split('\n').map((line) => `+${line}`).join('\n')}\n*** End Patch`;
}

function electronBinary() {
  if (process.platform === 'darwin') return path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  if (process.platform === 'win32') return path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  return path.join(ROOT, 'node_modules/electron/dist/electron');
}
function launch(env) {
  return new Promise((resolve, reject) => {
    const completionFile=path.join(userDataRoot,`ui-phase-${env.MANA_CODEX_UI_PHASE}-completed.json`);
    const child = spawn(electronBinary(), ['.', '--test-codex-native-ui', '--mute-audio'], { cwd: ROOT, env: { ...process.env, ...env, MANA_NATIVE_UI_COMPLETION_FILE:completionFile, MANA_DISABLE_AUDIO: '1', ELECTRON_RUN_AS_NODE: undefined }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', async (code) => {
      if(code!==0)return reject(new Error(`Codex native UI phase failed with exit ${code}`));
      try {
        const completion=JSON.parse(await fsp.readFile(completionFile,'utf8'));
        if(completion.phase!==env.MANA_CODEX_UI_PHASE||completion.passed!==true)throw new Error('invalid completion receipt');
        if(process.env.MANA_NATIVE_UI_EVIDENCE_DIR)await fsp.copyFile(completionFile,path.join(process.env.MANA_NATIVE_UI_EVIDENCE_DIR,`phase-${env.MANA_CODEX_UI_PHASE}-completed.json`));
        resolve();
      } catch(error) { reject(new Error(`Codex native UI phase ${env.MANA_CODEX_UI_PHASE} exited without completed assertions: ${error.message}`)); }
    });
  });
}

async function run() {
  await fsp.rm(userDataRoot, { recursive: true, force: true });
  process.env.MANA_USER_DATA_ROOT = userDataRoot;
  let patchCalls = 0;
  let continuousActive = false;
  let continuousDone = false;
  let continuousPatchIndex = 0;
  let stagedCandidate;
  const findText=(value,prefix)=>{if(typeof value==='string'&&value.startsWith(prefix))return value;if(value&&typeof value==='object')for(const child of Object.values(value).reverse()){const found=findText(child,prefix);if(found)return found;}return null;};
  const findPatch=value=>{if(typeof value==='string'){try{return findPatch(JSON.parse(value))}catch{const first=value.indexOf('{'),last=value.lastIndexOf('}');if(first>=0&&last>first)try{return findPatch(JSON.parse(value.slice(first,last+1)))}catch{}return null}}if(value&&typeof value==='object'){if(value.preparedOnly&&value.patch)return value.patch;for(const child of Object.values(value).reverse()){const found=findPatch(child);if(found)return found;}}return null;};
  const fake = await createFakeResponsesServer({
    respond(body) {
      const inputs = Array.isArray(body.input) ? body.input : [];
      const verificationInput=JSON.stringify(inputs);
      if(verificationInput.includes('Reply with exactly: MANA_RESPONSES_OK'))return {text:'MANA_RESPONSES_OK'};
      if(verificationInput.includes('Call the connection_probe tool exactly once'))return inputs.some(item=>item.type==='function_call_output')
        ? {text:'true'} : {namespace:'mcp__novel_tools',toolName:'connection_probe',arguments:{}};
      const findReview=value=>{if(typeof value==='string'&&value.startsWith('对冻结正文及资料进行一次只读一致性审查'))return value;if(value&&typeof value==='object')for(const child of Object.values(value)){const found=findReview(child);if(found)return found;}return null;};
      const prompt=findReview(inputs);
      if(prompt) {
        const bundle=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));
        return {text:JSON.stringify({reviews:bundle.targets.map(resourceRef=>({resourceRef,aspects:['timeline','viewpoint','character','world','style','format'],conclusion:'确定性审查接口夹具。',limitations:[]})),issues:[],resolutions:[]})};
      }
      const preparation=findText(inputs,'生成本次写作候选（writing_preparation）');
      if(preparation) {
        const request=JSON.parse(preparation.split('\n').at(-2));
        const wire=request.request+'\n'+request.originalRequest;
        let change;
        if(wire.includes('重写选中文本'))change={resourceRef:'chapter:chapter-006.md',content:'甲丁丙。\n'};
        else if(wire.includes('在光标处续写小说正文'))change={resourceRef:'chapter:chapter-006.md',content:'甲丁新增丙。\n'};
        else if(wire.includes('任务新章范围验收'))change={resourceRef:'chapter:chapter-008.md',content:request.request.includes('继续未完成任务')?'新'.repeat(100)+'\n'+'续'.repeat(900)+'\n':'新'.repeat(100)+'\n'};
        else if(wire.includes('精确纠错记忆'))change={resourceRef:'character-memory:qa-person',replacements:[{oldText:'"summary": "错误时刻"',newText:'"summary": "午夜"',all:false}]};
        else throw new Error('Unscripted ordinary preparation: '+request.request);
        stagedCandidate={participantCharacterRefs:wire.includes('精确纠错记忆')?['character:qa-person']:[],narrativePerspective:null,changes:[change]};
        return {text:JSON.stringify(stagedCandidate)};
      }
      if(findText(inputs,'针对候选的具体缺项执行一次定向修订'))return {text:JSON.stringify(stagedCandidate)};
      const committing=findText(inputs.findLast(item=>item.role==='user'),'提交本任务已冻结的候选');
      if(committing) {
        const boundary=inputs.findLastIndex(item=>item.role==='user'&&findText(item,'提交本任务已冻结的候选'));
        const current=inputs.slice(Math.max(0,boundary));
        if(current.some(item=>item.type==='custom_tool_call_output')) {
          if(committing.includes('精确纠错记忆')&&!requestInputText(current,50000).includes('hostedReview'))return {namespace:'mcp__novel_tools',toolName:'check_writing_task',arguments:{}};
          return {text:'冻结候选已提交。'};
        }
        const patch=findPatch(current);
        if(patch)return {customToolName:'apply_patch',input:patch};
        return {namespace:'mcp__novel_tools',toolName:'prepare_novel_patch',arguments:JSON.parse(committing.match(/参数 (\{[^}]+\})/u)[1])};
      }
      const commands = ['连续创作三个完整场景', '重启后继续刚才的对话', '拒绝测试：', '去 AI 味：', '普通问答：', '乙项目问答', '缓慢回答停止测试', '资料页世界观修改', '世界观脏稿冲突', '保存后停止', '重写选中文本', '在光标处续写小说正文', '人物卡修改'];
      commands.push('人物卡更新', '精确纠错记忆');
      commands.push('任务状态验收', '继续未完成任务', '任务状态重启', '任务阅读验收', '任务审校验收');
      commands.push('任务新章范围验收');
      const lastUser = inputs.findLastIndex(item => item.role === 'user' && commands.some(command => JSON.stringify(item.content).includes(command)));
      const wire = requestInputText(lastUser >= 0 ? inputs.slice(lastUser) : inputs, 50000);
      if (wire.includes('任务新章范围验收')) {
        const continuing = wire.includes('继续未完成任务');
        if (wire.includes('custom_tool_call_output')) return { text: continuing ? '新章继续已补足1000字。' : '新章仅保存100字，仍需继续。' };
        return { customToolName: 'apply_patch', input: continuing
          ? `*** Begin Patch\n*** Update File: chapters/chapter-008.md\n@@\n ${'新'.repeat(100)}\n+${'续'.repeat(900)}\n*** End Patch`
          : addChapterPatch({ fileName: 'chapter-008.md', content: '新'.repeat(100) }) };
      }
      if (wire.includes('任务阅读验收') || wire.includes('任务审校验收')) {
        if (!wire.includes('function_call_output')) return { namespace: 'mcp__novel_tools', toolName: 'read_novel_resource', arguments: { resourceRef: 'chapter:chapter-007.md' } };
        if(wire.includes('任务审校验收')&&!wire.includes('"hostedReview"'))return {namespace:'mcp__novel_tools',toolName:'check_writing_task',arguments:{}};
        return { text: wire.includes('任务审校验收') ? '审校报告已生成。' : '读取章节已完成。' };
      }
      if (wire.includes('任务状态重启')) return { text: '重启前保留未完成目标。' };
      if (wire.includes('继续未完成任务')) return wire.includes('custom_tool_call_output') ? { text: '继续任务已补足，原有内容保留。' }
        : { customToolName: 'apply_patch', input: `*** Begin Patch\n*** Update File: chapters/chapter-007.md\n@@\n 灯亮在雨中的小院。\n+${'山'.repeat(1000)}\n*** End Patch` };
      if (wire.includes('任务状态验收')) return wire.includes('custom_tool_call_output') ? { text: '本回合已保存短稿，目标仍未完成。' }
        : { customToolName: 'apply_patch', input: addChapterPatch({ fileName: 'chapter-007.md', content: '灯亮在雨中的小院。' }) };
      if (wire.includes('精确纠错记忆')) return wire.includes('custom_tool_call_output') ? { text: '原始记忆纠错已处理。' }
        : { customToolName: 'apply_patch', input: '*** Begin Patch\n*** Update File: character-memories/qa-person.json\n@@\n-      "summary": "错误时刻",\n+      "summary": "午夜",\n*** End Patch' };
      if (wire.includes('人物卡更新')) return wire.includes('custom_tool_call_output') ? { text: '已有人物卡更新完成。' }
        : { customToolName: 'apply_patch', input: '*** Begin Patch\n*** Update File: characters/qa-person.json\n@@\n-  "personality": "谨慎",\n+  "personality": "果断",\n*** End Patch' };
      if (wire.includes('人物卡修改')) return wire.includes('custom_tool_call_output') ? { text: '人物卡已保存。' }
        : { customToolName: 'apply_patch', input: '*** Begin Patch\n*** Add File: characters/qa-person.json\n+{"id":"qa-person","name":"验收角色","personality":"谨慎"}\n*** End Patch' };
      if (wire.includes('重写选中文本') || wire.includes('在光标处续写小说正文')) {
        if (wire.includes('custom_tool_call_output')) return { text: '明确范围编辑完成。' };
        const insert = wire.includes('在光标处续写小说正文');
        return { customToolName: 'apply_patch', input: `*** Begin Patch\n*** Update File: chapters/chapter-006.md\n@@\n-${insert ? '甲丁丙。' : '甲乙丙。'}\n+${insert ? '甲丁新增丙。' : '甲丁丙。'}\n*** End Patch` };
      }
      if (wire.includes('保存后停止')) return wire.includes('custom_tool_call_output')
        ? { text: '第一处已保存，正在继续第二处。', delayAfterDeltaMs: 8000 }
        : { customToolName: 'apply_patch', input: addChapterPatch({ fileName: 'chapter-005.md', content: '已经正式保存的第一处。' }) };
      if (wire.includes('资料页世界观修改') || wire.includes('世界观脏稿冲突')) {
        if (wire.includes('custom_tool_call_output')) return { text: '世界观修改已完成。' };
        const dirty = wire.includes('世界观脏稿冲突');
        return { customToolName: 'apply_patch', input: `*** Begin Patch\n*** Update File: world/lore.md\n@@\n-${dirty ? '群山城邦。' : '沿海城邦。'}\n+${dirty ? '沙漠城邦。' : '群山城邦。'}\n*** End Patch` };
      }
      if (wire.includes('乙项目问答')) return { text: '乙项目独立回答。' };
      if (wire.includes('缓慢回答停止测试')) return { text: '停止后应保留这段已显示文字。', delayAfterDeltaMs: 8000 };
      if (!continuousDone && wire.includes('连续创作三个完整场景')) continuousActive = true;
      if (continuousActive && continuousPatchIndex < continuousScenes.length) {
        const scene = continuousScenes[continuousPatchIndex];
        continuousPatchIndex += 1;
        return { customToolName: 'apply_patch', input: addChapterPatch(scene) };
      }
      if (continuousActive) {
        continuousActive = false;
        continuousDone = true;
        return { text: '三个完整场景均已在同一回合中逐章保存。' };
      }
      if (wire.includes('重启后继续刚才的对话')) return { text: '重启后已从原生 thread 继续对话。' };
      if (wire.includes('拒绝测试：提议再次覆盖当前章节') && patchCalls < 2) {
        patchCalls += 1;
        return { customToolName: 'apply_patch', input: `*** Begin Patch\n*** Update File: chapters/${chapterName}\n@@\n-${revised}\n+她转身离开。\n*** End Patch` };
      }
      if (wire.includes('custom_tool_call_output')) return { text: patchCalls > 1 ? '写入已取消，正文保持不变。' : '改写已确认并写入。' };
      if (wire.includes('semanticVerdict') && wire.includes('violations')) {
        patchCalls += 1;
        return { customToolName: 'apply_patch', input: `*** Begin Patch\n*** Update File: chapters/${chapterName}\n@@\n-${initial}\n+${revised}\n*** End Patch` };
      }
      if (wire.includes('detectorVersion') || wire.includes('candidates')) return { namespace: 'mcp__novel_tools', toolName: 'check_de_ai_minimality', arguments: { original: initial, candidate: revised, guidance: '只删除套话' } };
      if (wire.includes('去 AI 味：对当前章节做最小改写')) return { namespace: 'mcp__novel_tools', toolName: 'scan_de_ai_patterns', arguments: { resourceRef: `chapter:${chapterName}` } };
      if (wire.includes('普通问答：说明当前执行链')) return { text: '原生 Codex 问答已完成。' };
      return { text: '原生 Codex 测试完成。' };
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
    await novelData.writeWorld(novel.dir, { lore: '沿海城邦。\n' });
    await appConfig.save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
    await modelConfig.saveCredential({ id: 'fixture-key', name: 'Fixture Key', apiKey: 'fixture-secret' });
    await modelConfig.saveConnection({ id: 'fixture', name: 'QA Responses', credentialId: 'fixture-key', baseUrl: fake.origin, templateId: 'deepseek', auth: { mode: 'bearer' }, discovery:{status:'manual'}, models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash fixture' }] });
    const selection={connectionId:'fixture',modelId:'deepseek-v4-flash',reasoningEffort:null};
    await assert.rejects(modelConfig.setActive(selection),/验证/);
    const verifier=new (require('../src/main/codex-runtime/codexSessionService').CodexSessionService)();
    try { for(const mode of ['responses','tools'])await verifier.verifyModel({...selection,mode}); }
    finally { await verifier.dispose(); }
    await modelConfig.setActive(selection);
    const secondNovel = await novels.createNovel({ title: '链路隔离乙', dir: path.join(userDataRoot, 'qa-novel-b') });
    const common = { MANA_USER_DATA_ROOT: userDataRoot, MANA_UI_NOVEL_ID: novel.id, MANA_UI_SECOND_NOVEL_ID: secondNovel.id, MANA_UI_CHAPTER_NAME: chapterName, MANA_AUTOMATED_TEST: '1', NODE_ENV: 'production' };
    await launch({ ...common, MANA_CODEX_UI_PHASE: '1' });
    console.log('codex-native-ui-e2e: phase 1 complete');
    await launch({ ...common, MANA_CODEX_UI_PHASE: '2' });
    console.log('codex-native-ui-e2e: phase 2 complete');
    if (fake.requests.length < 4) throw new Error(`Expected multiple Responses tool-loop calls, got ${fake.requests.length}`);
    console.log('codex-native-ui-e2e: ok');
  } finally { await fake.close(); await fsp.rm(userDataRoot,{recursive:true,force:true}); }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
