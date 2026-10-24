'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
module.exports = async function ({ ui, shot, out, entry, data, service, before }) {
  const result = { before, rounds: [] };
  const save = () => fs.writeFile(path.join(out, 'chat-result.json'), JSON.stringify(result, null, 2));
  let request = `请整理${before.name}现有角色卡：把已有的外貌和性格整理为简短中文分行要点，每行一项。只整理已有信息，不联网补新事实，不新增场景、经历、动机或因果；不要为了简洁丢掉任何有效细节和限定。台词原文、背景中的作者限制、authorNote、其他字段及事实依据和来源关联都完整保留。请先读取当前角色资料，展示实际差异，等我确认后再保存。`;
  try {
    await ui(`const toggle=document.querySelector('button[title="AI 聊天"]');if(!toggle.className.includes('bg-vscode-active-item'))toggle.click();await wait(()=>{const r=document.querySelector('[data-testid="codex-input"]')?.getBoundingClientRect();return r&&r.left<innerWidth&&r.right<=innerWidth&&r.width>0},'visible chat panel');`);
    for (const action of ['reject', 'accept']) {
      const round = { action, request }; result.rounds.push(round); await save();
      await ui(`const el=await wait(()=>document.querySelector('[data-testid="codex-input"]'),'chat input');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(request)});el.dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>!document.querySelector('button[aria-label="发送"]').disabled,'send enabled');document.querySelector('button[aria-label="发送"]').click();await wait(()=>document.querySelector('[data-testid="codex-confirmation-card"]'),'chat diff',300000);`);
      const pending = [...service.pendingConfirmations.values()].find(p => p.run.entry?.id === entry.id);
      assert.ok(pending, 'real native file approval required');
      round.runId = pending.run.runId; round.evidence = pending.evidence;
      round.modelId = pending.run.modelId;
      await save();
      assert.deepEqual(await data.readCharacter(entry.dir, before.id), before, 'no write before chat approval');
      await ui(`document.querySelector('[data-testid="native-patch-diff"]')?.closest('details')?.setAttribute('open','');document.querySelector('[data-testid="codex-confirmation-card"]').scrollIntoView({block:'center'});await sleep(250);`);
      await shot('chat-' + action + '-pending');
      console.log('TEST_PROGRESS chat-' + action + '-pending-manual-review');
      const decisionFile = path.join(out, 'chat-' + action + '-decision.json');
      let decision;
      const start = Date.now();
      while (!decision && Date.now() - start < 1200000) {
        try { decision = JSON.parse(await fs.readFile(decisionFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (!decision) await sleep(300);
      }
      assert.equal(decision?.action, action, 'manual review decision must match round');
      round.manualReview = decision;
      await ui(`const card=document.querySelector('[data-testid="codex-confirmation-card"]');[...card.querySelectorAll('button')].find(b=>b.innerText.includes(${JSON.stringify(action === 'accept' ? '确认写入' : '拒绝')})).click();await wait(()=>!document.querySelector('[data-testid="codex-confirmation-card"]')&&!document.querySelector('button[aria-label="停止"]'),'chat finished',300000);`);
      const stored = await require('../src/main/store/chatRuns').get(round.runId);
      round.savedResources = stored.savedResources; round.taskResult = stored.taskResult;
      round.items = stored.items;
      round.after = await data.readCharacter(entry.dir, before.id);
      if (action === 'reject') assert.deepEqual(round.after, before);
      else {
        for (const [key, value] of Object.entries(before)) if (!['appearance', 'personality', 'updatedAt'].includes(key)) assert.deepEqual(round.after[key], value, 'unrequested field changed: ' + key);
        assert.ok(round.after.appearance !== before.appearance || round.after.personality !== before.personality, 'requested edit must reach formal data');
        assert.ok(stored.savedResources?.length, 'formal save receipt required');
        const audit = await require('../src/main/import/reviewStore').get(entry.dir, round.after._factReviewId);
        assert.equal(audit.state, 'committed');
        round.sourceReviewId = audit.id;
      }
      await shot('chat-' + action + '-finished'); await save();
    }
    const finalCard = result.rounds.at(-1).after;
    await ui(`const toggle=document.querySelector('button[title="AI 聊天"]');if(toggle.className.includes('bg-vscode-active-item'))toggle.click();const open=await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'character card entry');open.click();await wait(()=>document.querySelector(${JSON.stringify(`[data-resource-id="${finalCard.id}"] [data-character-field="appearance"] p`)})?.innerText===${JSON.stringify(finalCard.appearance)},'edited appearance visible');await sleep(300);`);
    await shot('chat-final-card');
    return { ok: true, artifact: 'chat-result.json' };
  } catch (error) { result.error = error.stack; throw error; }
  finally { await save(); }
};
