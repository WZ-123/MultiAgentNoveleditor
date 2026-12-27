'use strict';

const fsp = require('node:fs/promises');
const assert = require('node:assert/strict');
const path = require('node:path');
const novelData = require('../src/main/store/novelData');
const novels = require('../src/main/store/novels');

const ROOT = path.resolve(__dirname, '..');
const shots = process.env.MANA_NATIVE_UI_EVIDENCE_DIR ? path.resolve(process.env.MANA_NATIVE_UI_EVIDENCE_DIR) : path.join(ROOT, 'qa-screenshots');
const capturedNames = new Set();
const nativeTarget = `${process.platform}-${process.arch}`;

async function bounded(promise) {
    let timer;
    try { return await Promise.race([promise, new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('renderer observation did not settle')),5000);})]); }
    finally { clearTimeout(timer); }
}
async function waitFor(win, expression, timeout = 45_000) {
  const started = Date.now();
  try {
    while (Date.now() - started < timeout) {
      if (await bounded(win.webContents.executeJavaScript(`Boolean(${expression})`))) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    console.log('UI_OBSERVATION '+error.message);
  }
  await fsp.mkdir(shots,{recursive:true});
  const prefix=`phase-${process.env.MANA_CODEX_UI_PHASE||'1'}-wait-failure`;
  const state=await bounded(win.webContents.executeJavaScript(`({body:document.body.innerText,inputDisabled:document.querySelector('[data-testid="codex-input"]')?.disabled,runState:document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState})`)).catch(error=>({error:error.message}));
  await fsp.writeFile(path.join(shots,prefix+'.json'),JSON.stringify({expression,state},null,2));
  const image=await bounded(win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).catch(()=>null);
  if(image)await fsp.writeFile(path.join(shots,prefix+'.png'),image.toPNG());
  throw new Error(`UI wait timed out: ${expression}`);
}
async function clickButtonWhenReady(win, selector) {
  await waitFor(win, `(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find((candidate) => {
      if (!(candidate instanceof HTMLButtonElement) || candidate.matches(':disabled') || candidate.getAttribute('aria-disabled') === 'true') return false;
      const rect = candidate.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(candidate).visibility === 'visible';
    });
    if (!button) return false;
    button.click();
    return true;
  })()`);
}
async function send(win, text) {
  await waitFor(win, `document.querySelector('[data-testid="codex-input"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
  await win.webContents.executeJavaScript(`(() => { const el=document.querySelector('[data-testid="codex-input"]'); const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; setter.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
  await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
}
async function sendWithSkill(win, text, skillName) {
  await waitFor(win, `document.querySelector('[data-testid="codex-input"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
  await win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('mana:codex-prompt',{detail:{text:${JSON.stringify(text)},skillName:${JSON.stringify(skillName)}}}))`);
  await waitFor(win, `document.querySelector('[data-testid="codex-input"]')?.value === ${JSON.stringify(text)}`);
  await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
  await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
}
async function screenshot(win, name) {
  await fsp.mkdir(shots, { recursive: true });
  // Paint and capture without showing the test window or taking user focus.
  win.webContents.invalidate();
  await bounded(win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))'));
  const image = await bounded(win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true}));
  if (!image || image.isEmpty()) throw new Error(`screenshot ${name} captured an empty NativeImage`);
  const png = image.toPNG();
  if (!png.length) throw new Error(`screenshot ${name} encoded an empty PNG`);
  const file = path.join(shots, name);
  await fsp.writeFile(file, png);
  capturedNames.add(name);
  console.log('UI_SCREENSHOT '+name);
  return file;
}
async function waitText(win, text) {
  await waitFor(win, `document.body.innerText.includes(${JSON.stringify(text)}) && !document.querySelector('[data-testid="codex-streaming-message"]')`);
}
async function waitForSingleStructuredSave(win, reply, resourceRef, operation) {
  await waitFor(win, `(() => {
    const panel = document.querySelector('[data-testid="codex-chat-panel"]');
    if (panel?.dataset.runState !== 'completed') return false;
    const messages = panel.querySelectorAll('[data-testid="codex-message-user"], [data-testid="codex-message-assistant"]');
    const latestMessage = messages[messages.length - 1];
    if (latestMessage?.getAttribute('data-testid') !== 'codex-message-assistant' || !latestMessage.dataset.messageId) return false;
    const text = latestMessage.innerText || '';
    return text.includes(${JSON.stringify(reply)})
      && text.includes('本回合已结束 · 已保存 1 项修改')
      && text.includes(${JSON.stringify(`${resourceRef} · ${operation}`)});
  })()`);
}
async function completePhase(phase,details={}) {
  if(process.env.MANA_NATIVE_UI_COMPLETION_FILE)await fsp.writeFile(process.env.MANA_NATIVE_UI_COMPLETION_FILE,JSON.stringify({profile:process.env.MANA_CODEX_UI_PROFILE==='release'?'release':'full',...details,phase,nativeTarget,captures:[...capturedNames],passed:true,at:new Date().toISOString()}));
  return {failed:0};
}
async function waitForStoredRun(runStore, predicate, description) {
  const deadline = Date.now() + 5000;
  while (Date.now() <= deadline) {
    const match = (await runStore.list()).find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`persistent run store did not contain ${description}`);
}

async function mixedApproval(win, novel, runStore) {
  const request = '混合修改：把资产 asset:a 的名称改为青铜钥匙，其他字段保持原样，并把 chapter-005.md 改为“林澈收好青铜钥匙。”，一起确认后保存。';
  const refs = ['asset:a', 'chapter:chapter-005.md'];
  const { readResource } = require('../src/main/mcp/novelResources');
  const readBoth = () => Promise.all(refs.map(ref => readResource(novel, ref)));
  const before = await readBoth();
  const asset = JSON.parse(before[0].content);
  assert.equal(asset.name, '旧钥匙');
  assert.deepEqual(asset.extension, { origin: '钟楼' });
  assert.deepEqual(asset.grantedTo, [{ charId: 'lin', note: '交给林澈' }]);
  assert.ok(asset.updatedAt);
  assert.equal(before[1].content, '已经正式保存的第一处。\n');
  const expected = [JSON.stringify({ ...asset, name: '青铜钥匙' }, null, 2), '林澈收好青铜钥匙。\n'];

  await send(win, request);
  const card = `document.querySelector('[data-testid="codex-confirmation-card"]')`;
  await waitFor(win, card);
  const shown = await win.webContents.executeJavaScript(`(() => {
    const card = ${card};
    const entries = [...card.querySelectorAll('details')].filter(el => !el.closest('[data-testid="candidate-review"]'));
    for (const el of entries) if (!el.open) el.querySelector('summary').click();
    return {
      titles: entries.map(el => el.querySelector('summary').textContent.trim()).sort(),
      diffs: card.querySelectorAll('[data-testid="native-patch-diff"]').length,
      asset: [...entries.find(el => el.querySelector('summary').textContent.startsWith('asset:a ')).querySelectorAll('pre')].map(el => el.textContent),
      chapter: [...entries.find(el => el.querySelector('summary').textContent === 'chapter:chapter-005.md').querySelectorAll('[data-testid^="native-patch-line-"]')].map(el => [el.dataset.testid, el.textContent]),
      decisions: [...card.querySelectorAll('button:enabled')].map(el => el.innerText.trim()),
    };
  })()`);
  assert.deepEqual(shown.titles, ['asset:a · replace', refs[1]]);
  assert.deepEqual(shown.asset, [before[0].content, expected[0]]);
  assert.equal(shown.diffs, 1, 'the asset should have no duplicate raw patch');
  assert.deepEqual(shown.chapter, [['native-patch-line-removed', '-已经正式保存的第一处。'], ['native-patch-line-added', '+林澈收好青铜钥匙。']]);
  assert.deepEqual(shown.decisions, ['拒绝', '确认写入']);
  assert.deepEqual(await readBoth(), before, 'neither resource may change before approval');

  // The card has a nested scrolling viewport. Inspect the snapshots and the
  // chapter separately without changing its size or hiding either decision.
  for (const [index, name] of ['mixed-asset-before', 'mixed-asset-after', 'mixed-chapter-diff'].entries()) {
    await win.webContents.executeJavaScript(`(() => {
      const card = ${card};
      const targets = [...card.querySelectorAll('details[open] pre')];
      targets[${index}].scrollIntoView({block:'center',behavior:'instant'});
      card.scrollIntoView({block:'end',behavior:'instant'});
    })()`);
    await screenshot(win, name + '.png');
  }
  await win.webContents.executeJavaScript(`[...${card}.querySelectorAll('button')].find(b => b.innerText.trim() === '确认写入').click()`);
  await waitFor(win, `(() => {
    const panel = document.querySelector('[data-testid="codex-chat-panel"]');
    const reply = [...panel.querySelectorAll('[data-testid="codex-message-assistant"]')].at(-1);
    return panel.dataset.runState === 'completed' && !${card}
      && ['已保存并读回 2 项资源。','本回合已结束 · 已保存 2 项修改','asset:a · replace','chapter:chapter-005.md · replace'].every(text => reply?.innerText.includes(text));
  })()`);
  const record = await waitForStoredRun(runStore, run => run.requestText === request && run.status === 'completed', 'mixed native approval');
  const saved = record.savedResources;
  assert.deepEqual(saved.map(item => item.resourceRef).sort(), refs);
  assert.ok(saved[0].nativeItemId);
  assert.equal(saved[0].nativeItemId, saved[1].nativeItemId, 'expected one native patch');
  const after = await readBoth();
  assert.deepEqual(after.map(item => item.content), expected);
  for (const item of after) assert.equal(saved.find(r => r.resourceRef === item.resourceRef).newHash, item.sourceHash);
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-message-assistant"] [data-testid="execution-result"]')].at(-1).scrollIntoView({block:'center',behavior:'instant'})`);
  await screenshot(win, 'mixed-approval-receipt.png');
  console.log('TEST_PASS mixed_native_approval asset_snapshot_chapter_diff_same_commit');
  return { runId: record.runId, nativeItemId: saved[0].nativeItemId, savedRefs: refs };
}

async function runCodexNativeUiE2E(win) {
  const phase = process.env.MANA_CODEX_UI_PHASE || '1';
  const releaseOnly = process.env.MANA_CODEX_UI_PROFILE === 'release';
  win.webContents.on('did-start-navigation',()=>console.log('UI_NAVIGATION start'));
  win.webContents.on('did-finish-load',()=>console.log('UI_NAVIGATION loaded'));
  win.webContents.on('will-prevent-unload',()=>console.log('UI_NAVIGATION prevented'));
  win.webContents.on('console-message', event => { if (event.level === 'error') console.log('UI_RENDERER '+event.message); });
  await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')`);
  await waitFor(win, `document.querySelector('[data-testid="codex-input"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
  if (phase === '2') {
    const previous=JSON.parse(await fsp.readFile(path.join(path.dirname(process.env.MANA_NATIVE_UI_COMPLETION_FILE),'ui-phase-1-completed.json'),'utf8'));
    assert.ok(previous.restartBinding?.threadId,'phase one must record a real native conversation binding');
    assert.ok(previous.restartRun?.runId,'phase one must record the completed restart fixture run');
    await waitFor(win, `document.querySelector('[data-testid="continue-task"]') && document.body.innerText.includes('重启前保留未完成目标。') && [...document.querySelectorAll('[data-testid="task-word-count"]')].at(-1)?.innerText.includes('5000')`);
    await screenshot(win, 'task-completion-restart-incomplete.png');
    const runStore=require('../src/main/store/chatRuns');
    const runIdsBeforeSend=new Set((await runStore.list()).map(record=>record.runId));
    await send(win, '重启后继续刚才的对话');
    await waitText(win, '重启后已从原生 thread 继续对话。');
    const currentRun=await waitForStoredRun(runStore,record=>!runIdsBeforeSend.has(record.runId)&&record.requestText==='重启后继续刚才的对话'&&record.status==='completed'&&typeof record.text==='string'&&record.text.includes('重启后已从原生 thread 继续对话。'),'the fresh completed cold-restart turn');
    assert.notEqual(currentRun.runId,previous.restartRun.runId,'cold restart must create a fresh run');
    assert.equal(currentRun.conversationId,previous.restartBinding.conversationId,'cold restart run used a different conversation');
    assert.equal(currentRun.threadId,previous.restartBinding.threadId,'cold restart run used a different native thread');
    assert.ok(currentRun.turnId,'cold restart completed without a native turn id');
    const restored=await require('../src/main/store/chatHistory').getThread(previous.restartBinding.conversationId);
    assert.equal(restored.id,currentRun.conversationId,'cold restart turn was not stored in the original conversation');
    assert.equal(restored.codexBinding?.threadId,previous.restartBinding.threadId,'cold restart must resume the same native thread, not merely display a canned reply');
    assert.equal(restored.codexBinding.threadId,currentRun.threadId,'persistent history and current run native threads differ');
    await screenshot(win, 'codex-native-restart-resume.png');
    return completePhase(phase,{restartBinding:{conversationId:restored.id,threadId:restored.codexBinding.threadId},restartRun:{runId:currentRun.runId,conversationId:currentRun.conversationId,threadId:currentRun.threadId,turnId:currentRun.turnId,requestText:currentRun.requestText,responseText:currentRun.text},nativeThreadIdentityPreserved:true});
  }

  if (!releaseOnly) {
    // Full-suite project, continuous-writing, and data-panel journeys.
    await clickButtonWhenReady(win, '[data-testid="workspace-switcher-trigger"]');
    await waitFor(win, `document.querySelector('[data-testid="new-novel-writing-authorization"]')?.getBoundingClientRect().width > 0`);
    const newNovelAuthorization = await win.webContents.executeJavaScript(`(() => {
      const group=document.querySelector('[data-testid="new-novel-writing-authorization"]');
      return {text:group?.innerText||'',checked:group?.querySelector('input:checked')?.value||''};
    })()`);
    if (newNovelAuthorization.checked !== 'confirm-each-change' || !newNovelAuthorization.text.includes('允许在本项目内新增正文')) throw new Error('new novel authorization choices are missing or have the wrong default');
    await screenshot(win, 'codex-writing-authorization-choice.png');
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);

    await waitFor(win, `document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('逐次确认')`);
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="writing-authorization-toggle"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('新增正文已允许')`);
    await sendWithSkill(win, '连续创作三个完整场景，每个场景自然收束后保存，并在同一回合继续。', 'mana-fiction-writing');
    await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && document.body.innerText.includes('已保存并读回 3 项资源。')`);
    await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && document.querySelector('[data-testid="writing-progress"]')?.innerText.includes('chapter-004.md')`);
    await screenshot(win, 'codex-continuous-writing-progress.png');
    const continuousNovel = await novels.getNovelById(process.env.MANA_UI_NOVEL_ID);
    for (const chapter of ['chapter-002.md', 'chapter-003.md', 'chapter-004.md']) {
      if (!(await novelData.readChapter(continuousNovel.dir, chapter)).trim()) throw new Error(`${chapter} was not saved by the continuous native turn`);
    }
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="writing-authorization-toggle"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('逐次确认')`);

    await send(win, '普通问答：说明当前执行链');
    await waitText(win, '原生 Codex 问答已完成。');
    await screenshot(win, 'codex-native-chat.png');

    await win.webContents.executeJavaScript(`document.querySelector('button[title="在编辑器中打开角色卡"]').click()`);
    await waitFor(win, `document.body.innerText.includes('角色卡')`);
    await send(win, '人物卡修改：新增测试人物');
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitForSingleStructuredSave(win, '人物卡已按批准结果保存并读回。', 'character:qa-person', 'create');
    await waitFor(win, `document.body.innerText.includes('验收角色')`);
    if ((await novelData.readCharacter(continuousNovel.dir, 'qa-person')).name !== '验收角色') throw new Error('character not committed');
    await screenshot(win, 'chat-chain-character-refreshed.png');

    await novelData.writeCharacterMemory(continuousNovel.dir, { characterId: 'qa-person', factsKnown: [{ id: 'original-fact', summary: '错误时刻' }, { id: 'keep-fact', summary: '保留条目' }] });
    const initialMemory=await novelData.readCharacterMemory(continuousNovel.dir, 'qa-person');
    const memoryResourceRef='character-memory:qa-person';
    const memoryRequest='精确纠错记忆：把验收角色原记忆的错误时刻改为午夜，保留其他条目，修改后审查。';
    console.log('TEST_CHECK memory-send');
    await send(win, memoryRequest);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    assert.deepEqual(await novelData.readCharacterMemory(continuousNovel.dir, 'qa-person'),initialMemory,'pending memory correction changed formal data');
    console.log('TEST_CHECK memory-approval-visible');
    await screenshot(win, 'design-memory-correction-pending.png');
    await win.webContents.executeJavaScript(`(() => { const button=[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('拒绝')); if (!button) throw new Error('memory reject button missing'); button.click(); })()`);
    await waitFor(win, `!document.querySelector('[data-testid="codex-streaming-message"]') && !document.querySelector('[data-testid="codex-confirmation-card"]') && document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'interrupted' && document.body.innerText.includes('已拒绝本次修改，本次差异未保存。正文保持不变。你可以直接提出修改意见，我会据此修订并重新交你确认。')`);
    console.log('TEST_CHECK memory-rejected-terminal');
    assert.deepEqual(await novelData.readCharacterMemory(continuousNovel.dir, 'qa-person'),initialMemory,'rejected memory correction changed formal data');
    const memoryRunStore=require('../src/main/store/chatRuns');
    const priorMemoryRunIds=new Set((await memoryRunStore.list()).map(run=>run.runId));
    console.log('TEST_CHECK memory-second-send');
    await send(win, memoryRequest);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    console.log('TEST_CHECK memory-second-approval');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitFor(win, `!document.querySelector('[data-testid="codex-streaming-message"]') && document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed'`);
    console.log('TEST_CHECK memory-approved');
    const correctedMemory=await novelData.readCharacterMemory(continuousNovel.dir, 'qa-person');
    const expectedMemory={...initialMemory,factsKnown:initialMemory.factsKnown.map(fact=>fact.id==='original-fact'?{...fact,summary:'午夜'}:fact)};
    assert.deepEqual(correctedMemory,expectedMemory,'approved memory correction was not the exact single intended modification');
    const memoryRun=await waitForStoredRun(memoryRunStore,run=>run.requestText===memoryRequest&&!priorMemoryRunIds.has(run.runId)&&run.status==='completed'&&run.taskResult&&run.savedResources?.length===1&&run.savedResources[0].resourceRef===memoryResourceRef,'fresh accepted memory correction');
    assert.deepEqual(memoryRun.memoryBaselines?.[memoryResourceRef],initialMemory,'historical memory snapshot changed during explicit correction');
    assert.equal(memoryRun.taskResult?.objective?.status,'met','memory correction review incomplete: '+JSON.stringify(memoryRun.taskResult?.objective));
    const reviewRecord = memoryRun.taskResult.evidence.reviewRecord;
    assert.ok(reviewRecord,'memory review record was not persisted');
    assert.deepEqual(reviewRecord.coverageClaimed,[memoryResourceRef],'memory review did not claim its declared target');
    assert.strictEqual(reviewRecord.coverageVerified,true,'memory review target scope was not verified');
    assert.strictEqual(reviewRecord.evidenceVerified,true,'memory review evidence was not verified');
    await waitFor(win, `[...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('执行证据齐全')`);
    await screenshot(win, 'design-memory-correction-approved.png');

    await send(win, '人物卡更新：修改现有人物的性格');
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitForSingleStructuredSave(win, '已有人物卡更新已保存并读回。', 'character:qa-person', 'replace');
    await waitFor(win, `document.body.innerText.includes('果断')`);
    if ((await novelData.readCharacter(continuousNovel.dir, 'qa-person')).personality !== '果断') throw new Error('existing character update not committed');
    await screenshot(win, 'chat-chain-existing-character-updated.png');

    await win.webContents.executeJavaScript(`document.querySelector('button[title="在编辑器中打开世界观"]').click()`);
    await waitFor(win, `document.body.innerText.includes('沿海城邦。')`);
    await send(win, '资料页世界观修改：把沿海城邦改为群山城邦');
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitForSingleStructuredSave(win, '世界观修改已保存并读回。', 'world:lore', 'replace');
    await waitFor(win, `document.body.innerText.includes('群山城邦。') && !document.body.innerText.includes('沿海城邦。')`);
    if (!(await novelData.readWorld(continuousNovel.dir)).lore.includes('群山城邦。')) throw new Error('world not committed');
    await screenshot(win, 'chat-chain-world-refreshed.png');

    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="data-tab-edit"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="data-tab-editor-textarea"]')`);
    const dirtyWorldText=JSON.stringify({...await novelData.readWorld(continuousNovel.dir),lore:'我的世界观草稿'},null,2);
    await win.webContents.executeJavaScript(`(() => { const el=document.querySelector('[data-testid="data-tab-editor-textarea"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(dirtyWorldText)}); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await send(win, '世界观脏稿冲突：把群山城邦改为沙漠城邦');
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitForSingleStructuredSave(win, '世界观修改已保存并读回。', 'world:lore', 'replace');
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="data-tab-save"]').click()`);
    await waitFor(win, `document.body.innerText.includes('资料在编辑后已变化') && document.body.innerText.includes('草稿已保留')`);
    if(!(await novelData.readWorld(continuousNovel.dir)).lore.includes('沙漠城邦。'))throw new Error('dirty draft overwrote concurrent AI save');
    if (await win.webContents.executeJavaScript(`document.querySelector('[data-testid="data-tab-editor-textarea"]').value`) !== dirtyWorldText) throw new Error('dirty world draft overwritten');
    await screenshot(win, 'chat-chain-world-dirty-conflict.png');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="data-tab-editor"] button')].find(b=>b.innerText.includes('取消')).click()`);
    await waitFor(win, `document.body.innerText.includes('沙漠城邦。')`);
  }

  if (releaseOnly) {
    await clickButtonWhenReady(win, 'button[type="button"][data-chapter-file="chapter-001.md"]');
    await waitFor(win, `document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('她感到一种难以言喻的疲惫。')`);
  }
  await send(win, '去 AI 味：对当前章节做最小改写');
  await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
  if (!releaseOnly) {
    await win.webContents.executeJavaScript(`(() => { const el=document.querySelector('[data-testid="codex-input"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'甲项目未发送草稿'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await win.webContents.reload();
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]') && document.querySelector('[data-testid="codex-input"]')?.value === '甲项目未发送草稿'`);
    await screenshot(win, 'codex-native-de-ai.png');
    // A pending approval must survive switching projects and conversations.
    const secondId = process.env.MANA_UI_SECOND_NOVEL_ID;
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="workspace-switcher-trigger"]').click()`);
    await waitFor(win, `document.querySelector('[data-novel-id="${secondId}"] [data-testid="switch-novel"]')`);
    await win.webContents.executeJavaScript(`document.querySelector('[data-novel-id="${secondId}"] [data-testid="switch-novel"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="workspace-switcher-trigger"]')?.innerText.includes('链路隔离乙')`);
    await waitFor(win, `!document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await send(win, '乙项目问答');
    await waitText(win, '乙项目独立回答。');
    await screenshot(win, 'chat-chain-project-b.png');
    const originalId = process.env.MANA_UI_NOVEL_ID;
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="workspace-switcher-trigger"]').click()`);
    await waitFor(win, `document.querySelector('[data-novel-id="${originalId}"] [data-testid="switch-novel"]')`);
    await win.webContents.executeJavaScript(`document.querySelector('[data-novel-id="${originalId}"] [data-testid="switch-novel"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    if (await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-input"]').value`) !== '甲项目未发送草稿') throw new Error('project draft was lost or crossed projects');
    await screenshot(win, 'chat-chain-restored-approval.png');
  }

  await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-confirmation-card"] details')?.setAttribute('open','')`);
  await waitFor(win, `document.querySelector('[data-testid="native-patch-line-added"]') && document.querySelector('[data-testid="native-patch-line-removed"]')`);
  const patchLineClasses = await win.webContents.executeJavaScript(`({
    added: document.querySelector('[data-testid="native-patch-line-added"]')?.className || '',
    removed: document.querySelector('[data-testid="native-patch-line-removed"]')?.className || '',
  })`);
  if (!patchLineClasses.added.includes('text-emerald') || !patchLineClasses.removed.includes('text-rose')) throw new Error('native patch diff does not distinguish added and removed lines');
  await screenshot(win, 'codex-native-write-confirmation.png');
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find((button)=>button.innerText.includes('确认写入')).click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && document.body.innerText.includes('已保存并读回 1 项资源。')`);
  if (releaseOnly) {
    await waitFor(win, `document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('她很疲惫。')`);
  }

  const novel = await novels.getNovelById(process.env.MANA_UI_NOVEL_ID);
  const continuationService=require('../src/main/codex-runtime').getCodexSessionService();
  const runStore=require('../src/main/store/chatRuns');
  const approvedRun = await waitForStoredRun(runStore, (record) => record.status === 'completed'
    && record.requestText === '去 AI 味：对当前章节做最小改写'
    && record.savedResources?.some((saved) => saved.resourceRef === 'chapter:chapter-001.md'),
  'the completed first native approval');
  const persistentReceipts = {
    approval: { runId: approvedRun.runId, savedRefs: approvedRun.savedResources.map((saved) => saved.resourceRef) },
  };
  if ((await novelData.readChapter(novel.dir, process.env.MANA_UI_CHAPTER_NAME)) !== '她很疲惫。\n') throw new Error('accepted mutation was not written');
  await screenshot(win, 'codex-native-approved-write.png');

  await sendWithSkill(win, '拒绝测试：提议再次覆盖当前章节', 'mana-de-ai');
  await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find((button)=>button.innerText.includes('拒绝')).click()`);
  await waitFor(win, `!document.querySelector('[data-testid="codex-streaming-message"]') && !document.querySelector('[data-testid="codex-confirmation-card"]') && document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'interrupted' && document.body.innerText.includes('已拒绝本次修改，本次差异未保存。正文保持不变。你可以直接提出修改意见，我会据此修订并重新交你确认。')`);
  if ((await novelData.readChapter(novel.dir, process.env.MANA_UI_CHAPTER_NAME)) !== '她很疲惫。\n') throw new Error('rejected mutation changed the chapter');
  const rejectedRun = await waitForStoredRun(runStore, (record) => record.status === 'interrupted'
    && record.requestText === '拒绝测试：提议再次覆盖当前章节'
    && record.userRejection
    && record.savedResources?.length === 0,
  'the interrupted native refusal');
  persistentReceipts.refusal = { runId: rejectedRun.runId, rejected: true };
  const retainedSaveStatus = await win.webContents.executeJavaScript(`document.querySelector('[data-testid="writing-progress"]')?.innerText || null`);
  if (retainedSaveStatus !== null && (!retainedSaveStatus.includes('最近保存：') || retainedSaveStatus.includes('最近保存：尚未保存'))) throw new Error('a no-save follow-up erased the last successful save record');
  await screenshot(win, 'codex-native-rejected-write.png');
  if (!releaseOnly) {
    await send(win, '缓慢回答停止测试');
    await waitFor(win, `document.querySelector('[data-testid="codex-streaming-message"]')?.innerText.includes('停止后应保留')`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="停止"]').click()`);
    await waitFor(win, `!document.querySelector('[data-testid="codex-streaming-message"]') && document.body.innerText.includes('停止后应保留这段已显示文字。') && document.body.innerText.includes('已停止')`);
    await screenshot(win, 'chat-chain-stopped-history.png');
  }

  await send(win, '保存后停止：先保存一处，再继续下一处');
  await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-streaming-message"]')?.innerText.includes('第一处已保存')`);
  await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="停止"]').click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'interrupted' && document.body.innerText.includes('此前保存已保留，后续内容未完成')`);
  const partialRun = await waitForStoredRun(runStore, (record) => record.status === 'interrupted'
    && record.requestText === '保存后停止：先保存一处，再继续下一处'
    && record.savedResources?.length === 1
    && record.savedResources[0].resourceRef === 'chapter:chapter-005.md',
  'the interrupted partial-save receipt');
  persistentReceipts.partialSave = { runId: partialRun.runId, status: partialRun.status, savedRefs: [partialRun.savedResources[0].resourceRef] };
  if (!(await novelData.readChapter(novel.dir, 'chapter-005.md')).includes('已经正式保存的第一处。')) throw new Error('stop rolled back committed content');
  if ((await novelData.readChapter(novel.dir, process.env.MANA_UI_CHAPTER_NAME)) !== '她很疲惫。\n') throw new Error('later stopped save changed the previously approved chapter');
  await screenshot(win, 'chat-chain-partial-save-stopped.png');
  persistentReceipts.mixedApproval = await mixedApproval(win, novel, runStore);

  if (!releaseOnly) {
    async function queueEditorCommand(start, end, label) {
      await clickButtonWhenReady(win, 'button[type="button"][data-chapter-file="chapter-006.md"]');
      await waitFor(win, `document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('甲')`);
      await win.webContents.executeJavaScript(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]').setSelectionRange(${start},${end})`);
      await new Promise(resolve => setTimeout(resolve, 100));
      await win.webContents.executeJavaScript(`document.querySelector('.cm-content').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:200}))`);
      await waitFor(win, `document.querySelector('[role="menu"]')`);
      await win.webContents.executeJavaScript(`[...document.querySelectorAll('[role="menu"] button')].find(b=>b.innerText.includes(${JSON.stringify(label)})).click()`);
      await waitFor(win, `document.querySelector('[data-testid="chat-edit-scope"]')?.innerText.includes('chapter-006.md')`);
    }
    await queueEditorCommand(1, 2, 'AI 重写选中段落');
    await clickButtonWhenReady(win, 'button[type="button"][data-chapter-file="chapter-001.md"]');
    await waitFor(win, `document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('她很疲惫')`);
    await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await screenshot(win, 'chat-chain-bound-selection.png');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed'`);
    if (await novelData.readChapter(novel.dir, 'chapter-006.md') !== '甲丁丙。\n') throw new Error('queued selection target changed');
    if (await novelData.readChapter(novel.dir, 'chapter-001.md') !== '她很疲惫。\n') throw new Error('switching chapter redirected queued edit');

    await queueEditorCommand(2, 2, '在光标处续写');
    await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed'`);
    if (await novelData.readChapter(novel.dir, 'chapter-006.md') !== '甲丁新增丙。\n') throw new Error('insertion changed content outside the cursor');
    await waitFor(win, `document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value === '甲丁新增丙。\\n'`);
    await screenshot(win, 'chat-chain-insertion.png');

    await queueEditorCommand(1, 2, 'AI 重写选中段落');
    await win.webContents.executeJavaScript(`(() => { const el=document.querySelector('[data-testid="chapter-editor-compat-textarea"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'新的章节版本。\\n'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-error"]')?.innerText.includes('版本')`);
    await screenshot(win, 'chat-chain-stale-selection.png');

    // Real renderer -> preload -> feedback IPC -> formal outbox, with real capturePage.
    const feedbackState = await win.webContents.executeJavaScript(`(async () => {
      const result = await window.mana.feedback.submit({feedbackId:'fb-ui-security',userInput:{issueTitle:'隔离反馈验收',feedbackMode:'opinion-only'}},{includeScreenshot:true});
      const record = await window.mana.feedback.getRecord(result.feedbackId);
      const records = await window.mana.feedback.listOutbox();
      let illegalRejected = false, duplicateRejected = false;
      try { await window.mana.feedback.submit({feedbackId:'../outside'}); } catch { illegalRejected = true; }
      try { await window.mana.feedback.submit({feedbackId:result.feedbackId}); } catch { duplicateRejected = true; }
      return {id:result.feedbackId,attachmentCount:record.payload.attachments.length,syncStatus:record.syncStatus,listed:records.some(item=>item.feedbackId===result.feedbackId),illegalRejected,duplicateRejected};
    })()`);
    if (feedbackState.attachmentCount !== 1 || feedbackState.syncStatus !== 'pending' || !feedbackState.listed || !feedbackState.illegalRejected || !feedbackState.duplicateRejected) throw new Error('renderer feedback security flow failed: ' + JSON.stringify(feedbackState));
    const outbox = require('../src/main/store/feedbackOutbox');
    const feedbackRecord = await outbox.getRecord(feedbackState.id);
    if (!(await outbox.readAttachment(feedbackState.id, feedbackRecord.payload.attachments[0])).length) throw new Error('real screenshot attachment missing');
  }

  await sendWithSkill(win, '任务状态验收：创作到1000—1200字，先保存短稿。', 'mana-novel-workspace');
  await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && document.body.innerText.includes('已保存并读回 1 项资源。')`);
  await waitFor(win, `document.querySelector('[data-testid="continue-task"]') && [...document.querySelectorAll('[data-testid="task-word-count"]')].at(-1)?.innerText.includes('容差 0%') && [...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('目标尚未完成')`);
  const shortfallRun = await waitForStoredRun(runStore, (record) => record.status === 'completed'
    && record.requestText === '任务状态验收：创作到1000—1200字，先保存短稿。'
    && record.taskResult?.goalStatus === 'incomplete'
    && record.taskId
    && record.savedResources?.some((saved) => saved.resourceRef === 'chapter:chapter-007.md'),
  'the first persisted shortfall source run');
  if (await novelData.readChapter(novel.dir, 'chapter-007.md') !== '灯亮在雨中的小院。\n') throw new Error('shortfall rolled back a legal save');
  await screenshot(win, 'task-completion-shortfall-saved.png');
  await win.webContents.reload();
  await waitFor(win, `document.querySelector('[data-testid="continue-task"]')`);
  const preserved = await Promise.all((await novelData.listChapters(novel.dir))
    .filter((chapter) => chapter.name !== 'chapter-007.md')
    .map(async (chapter) => [chapter.name, await novelData.readChapter(novel.dir, chapter.name)]));
  if (!releaseOnly) assert.deepEqual(preserved.map(([name]) => name), ['chapter-001.md','chapter-002.md','chapter-003.md','chapter-004.md','chapter-005.md','chapter-006.md']);
  await win.webContents.executeJavaScript(`document.querySelector('[data-testid="continue-task"]').click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-input"]')?.value.includes('继续未完成任务')`);
  // Capture the draft actually created by the old Continue button. Replaying
  // this exact persisted draft models restoration after another attempt runs.
  const oldContinueDraft=await win.webContents.executeJavaScript(`Object.entries(sessionStorage).filter(([key])=>key.startsWith('mana-chat:')&&key.includes(':draft:')&&!key.endsWith(':attempt')).find(([,value])=>{try{return !!JSON.parse(value).continueFromRunId;}catch{return false;}})`);
  if(!oldContinueDraft)throw new Error('actual Continue button did not persist a source-bound draft');
  await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
  await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
  if (!releaseOnly) {
    await win.webContents.executeJavaScript(`sessionStorage.setItem(${JSON.stringify(oldContinueDraft[0])},${JSON.stringify(oldContinueDraft[1])})`);
    await win.webContents.reload();
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]') && document.querySelector('[data-testid="codex-input"]')?.value.includes('继续未完成任务')`);
    if(await win.webContents.executeJavaScript(`Boolean(document.querySelector('button[aria-label="发送"]')&&!document.querySelector('button[aria-label="发送"]').disabled)`))throw new Error('restored old draft allowed a second send while the newer attempt was active');
    if(await novelData.readChapter(novel.dir,'chapter-007.md')!=='灯亮在雨中的小院。\n')throw new Error('restoring old draft changed formal content before approval');
    await screenshot(win,'continuation-old-draft-active.png');
  }
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
  await waitFor(win, `document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && document.body.innerText.includes('已保存并读回 1 项资源。')`);
  await waitFor(win, `!document.querySelector('[data-testid="continue-task"]') && [...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('执行证据齐全')`);
  const continuedRun = await waitForStoredRun(runStore, (record) => record.status === 'completed'
    && record.continuedFromRunId === shortfallRun.runId
    && record.taskId === shortfallRun.taskId
    && record.taskResult?.goalVerified === true
    && record.savedResources?.some((saved) => saved.resourceRef === 'chapter:chapter-007.md'),
  'the completed continuation of the actual shortfall run');
  persistentReceipts.continuation = { sourceRunId: shortfallRun.runId, runId: continuedRun.runId, continuedFromRunId: continuedRun.continuedFromRunId, savedRefs: continuedRun.savedResources.map((saved) => saved.resourceRef) };
  const continuedContent = await novelData.readChapter(novel.dir, 'chapter-007.md');
  if (!continuedContent.startsWith('灯亮在雨中的小院。\n') || continuedContent.length < 1000) throw new Error('continuation overwrote the prior saved content');
  for (const [name, content] of preserved) if (await novelData.readChapter(novel.dir, name) !== content) throw new Error('continuation changed already finished chapter ' + name);
  await screenshot(win, 'task-completion-continued.png');
  if (!releaseOnly) {
    const nativeStart=continuationService._startNativeTurn;
    let staleNativeCalls=0;
    continuationService._startNativeTurn=async function(...args){staleNativeCalls++;return nativeStart.apply(this,args);};
    try{
      await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
      await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
      await waitFor(win, `document.querySelector('[data-testid="codex-error"]')?.innerText.includes('已有更新尝试或已完成')`);
      if(staleNativeCalls)throw new Error('old restored Continue draft reached a semantic or author turn after completion');
      if(await win.webContents.executeJavaScript(`Boolean(document.querySelector('[data-testid="codex-confirmation-card"]'))`))throw new Error('stale source reached approval');
      if(await novelData.readChapter(novel.dir,'chapter-007.md')!==continuedContent)throw new Error('stale source rewrote completed prose');
      for(const [name,content] of preserved)if(await novelData.readChapter(novel.dir,name)!==content)throw new Error('stale source changed earlier chapter '+name);
      await screenshot(win,'continuation-old-draft-completed-rejected.png');
      console.log('TEST_PASS restored_old_continue_button active_send_disabled_then_completed_source_rejected_before_model_and_write');
    }finally{continuationService._startNativeTurn=nativeStart;}
    await sendWithSkill(win, '读取当前章节：任务阅读验收', '');
    await waitText(win, '读取章节已完成。');
    await waitFor(win, `[...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('执行证据齐全')`);
    await sendWithSkill(win, '审校：任务审校验收', 'mana-consistency-review');
    await waitText(win, '审校报告已生成。');
    await waitFor(win, `[...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('执行证据齐全') && [...document.querySelectorAll('[data-testid="task-review-status"]')].at(-1)?.innerText.includes('已核验')`);
    await screenshot(win, 'formal-readonly-review-verified.png');
    // Existing book text exceeds 1000 characters; it cannot satisfy this new chapter.
    const beforeNextChapter = await Promise.all(['chapter-001.md','chapter-002.md','chapter-003.md','chapter-004.md','chapter-005.md','chapter-006.md','chapter-007.md'].map(async name => [name, await novelData.readChapter(novel.dir, name)]));
    await sendWithSkill(win, '写下一章，1000字：任务新章范围验收', 'mana-fiction-writing');
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitText(win, '已保存并读回 1 项资源。正文 100 字。');
    await waitFor(win, `document.querySelector('[data-testid="continue-task"]') && [...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('目标尚未完成')`);
    if (await novelData.readChapter(novel.dir, 'chapter-008.md') !== '新'.repeat(100) + '\n') throw new Error('new chapter shortfall was not saved correctly');
    await screenshot(win, 'editor-workflow-new-chapter-shortfall.png');
    // Simulate a durable v2 task before exercising the actual Continue button.
    const legacyTask=(await runStore.list()).find(record=>record.taskRequestText==='写下一章，1000字：任务新章范围验收');
    if(!legacyTask)throw new Error('legacy continuation fixture lacks a saved source task');
    legacyTask.taskConstraints.intentBinding.version=2;legacyTask.taskResult.constraints.intentBinding.version=2;
    await runStore.save(legacyTask);

    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="continue-task"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-input"]')?.value.includes('继续未完成任务')`);
    await win.webContents.executeJavaScript(`(() => {const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'继续未完成任务：任务新章范围验收');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await new Promise(resolve => setTimeout(resolve, 100));
    await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-confirmation-card"]')`);
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
    await waitText(win, '已保存并读回 1 项资源。正文 1000 字。');
    await waitFor(win, `!document.querySelector('[data-testid="continue-task"]') && [...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.innerText.includes('执行证据齐全')`);
    if (await novelData.readChapter(novel.dir, 'chapter-008.md') !== '新'.repeat(100) + '\n' + '续'.repeat(900) + '\n') throw new Error('continued new chapter is incorrect');
    for (const [name, content] of beforeNextChapter) if (await novelData.readChapter(novel.dir, name) !== content) throw new Error('new chapter task modified an earlier chapter ' + name);
    await screenshot(win, 'editor-workflow-new-chapter-continued.png');
    console.log('TEST_PASS legacy_next_chapter_ui shortfall_100_then_continue_1000_without_counting_or_changing_old_chapters');
    await sendWithSkill(win, '任务状态重启：最终目标5000字', 'mana-novel-workspace');
    await waitText(win, '重启前保留未完成目标。');
    await waitFor(win, `document.querySelector('[data-testid="continue-task"]')`);
    const missingBaselineSource=(await runStore.list()).find(record=>record.requestText==='任务状态重启：最终目标5000字');
    if(!missingBaselineSource)throw new Error('missing baseline scenario lacks a real unfinished source');
    missingBaselineSource.taskRequestText+='；保留任务开始前的原始记忆';
    for(const constraints of [missingBaselineSource.taskConstraints,missingBaselineSource.taskResult.constraints]){constraints.intentBinding.version=2;constraints.preserveOriginalMemories=true;}
    delete missingBaselineSource.memoryBaselines;delete missingBaselineSource.memoryBaselinesAvailable;
    await runStore.save(missingBaselineSource);
    const beforeMissingBaseline=await novelData.readChapter(novel.dir,'chapter-007.md');
    await win.webContents.executeJavaScript(`document.querySelector('[data-testid="continue-task"]').click()`);
    await waitFor(win, `document.querySelector('[data-testid="codex-input"]')?.value.includes('继续未完成任务')`);
    await waitFor(win, `document.querySelector('button[aria-label="发送"]') && !document.querySelector('button[aria-label="发送"]').disabled`);
    await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
    await waitText(win, '原任务缺少开始时的记忆快照');
    if(await win.webContents.executeJavaScript(`Boolean(document.querySelector('[data-testid="codex-confirmation-card"]'))`))throw new Error('missing historical baseline reached write approval');
    if(await novelData.readChapter(novel.dir,'chapter-007.md')!==beforeMissingBaseline)throw new Error('failed legacy continuation changed chapter');
    const failedContinuation=(await runStore.list()).find(record=>record.continuedFromRunId===missingBaselineSource.runId&&record.status==='failed');
    if(!failedContinuation||failedContinuation.savedResources.length)throw new Error('missing baseline failure lacked durable no-write state');
    await screenshot(win,'legacy-continuation-missing-memory-baseline.png');
    console.log('TEST_PASS legacy_missing_memory_baseline_ui failed_before_approval_without_formal_changes');
  }
  // An explicit new task still works and supplies phase two's restart fixture.
  const earlierRunIds=new Set((await runStore.list()).map(record=>record.runId));
  let restartListener,restartTimer;
  const restartTerminal=new Promise((resolve,reject)=>{
    restartTimer=setTimeout(()=>reject(new Error('new restart fixture did not reach its own terminal event')),45000);
    restartListener=event=>{
      if(earlierRunIds.has(event.runId)||!['turn_completed','turn_failed','turn_interrupted'].includes(event.type))return;
      const record=continuationService.runRecords.get(event.runId);
      if(record?.requestText==='任务状态重启：最终目标5000字')resolve(record);
    };
    continuationService.on('event',restartListener);
  });
  restartTerminal.catch(()=>{});
  let restartRun;
  try{
    await sendWithSkill(win, '任务状态重启：最终目标5000字', 'mana-novel-workspace');
    restartRun=await restartTerminal;
    await waitText(win, '重启前保留未完成目标。');
    await waitFor(win, `document.querySelector('[data-testid="continue-task"]')`);
  }finally{clearTimeout(restartTimer);continuationService.off('event',restartListener);}
  assert.equal(restartRun?.status,'completed','the new attempt, rather than an earlier identical reply, must finish before restart');
  assert.ok(restartRun,'restart fixture must have a completed model turn with its unfinished goal persisted');
  const persistedRestartRun=await waitForStoredRun(runStore,record=>record.runId===restartRun.runId&&record.status==='completed'&&record.requestText==='任务状态重启：最终目标5000字'&&typeof record.text==='string'&&record.text.includes('重启前保留未完成目标。')&&record.turnId,'the completed restart fixture');
  const restartThread=await require('../src/main/store/chatHistory').getThread(persistedRestartRun.conversationId);
  assert.ok(restartThread.codexBinding?.threadId,'restart fixture must have a native thread binding');
  assert.equal(persistedRestartRun.threadId,restartThread.codexBinding.threadId,'restart fixture run and history native threads differ');
  return completePhase(phase,{restartBinding:{conversationId:restartThread.id,threadId:restartThread.codexBinding.threadId},restartRun:{runId:persistedRestartRun.runId,conversationId:persistedRestartRun.conversationId,threadId:persistedRestartRun.threadId,turnId:persistedRestartRun.turnId,requestText:persistedRestartRun.requestText,responseText:persistedRestartRun.text},persistentReceipts});
}

module.exports = { runCodexNativeUiE2E };
