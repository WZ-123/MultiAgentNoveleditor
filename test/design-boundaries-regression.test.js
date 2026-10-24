'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-design-boundaries-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  let total = 0;
  async function test(label, fn) { await fn(); total++; console.log('PASS boundaries ' + label); }
  try {
    const extractor = require('../src/main/import/chatboxDraftExtractor');
    await test('lossless JSON recovery preserves literal comma braces and all controls, never provider rewrites', async () => {
      const content = '他写下,}\n然后离开\r\n尾声\t,]';
      const raw = '{"chapters":[{"content":"' + content + '",}],}';
      assert.equal(extractor.parseJsonFromText(raw).chapters[0].content, content);
      const long = '原文'.repeat(15000) + ',}\n最后正文';
      assert.equal(extractor.parseJsonFromText('{"content":"' + long + '"}').content, long);
      assert.throws(() => extractor.parseJsonFromText('{"content":"未闭合'));
    });
    await test('heading boundaries preserve prefix, arbitrary subheadings, fenced code and every byte', async () => {
      const content = '开场正文必须保留。\n## 插曲甲\n甲段。\n## 插曲乙\n乙段。';
      assert.equal(extractor.normalizeExtraction({ chapters: [{ content }] }).chapters[0].content, content);
      assert.equal(extractor.normalizeExtraction({ chapters: [{ content }] }).chapters.length, 1);
      assert.equal(extractor.normalizeExtraction({ chapters: [{ content }] }).chapters[0].confident, false);
      const { stripHtmlToText, isLikelyChatboxHtml, parseChatboxHtml } = require('../src/main/import/chatboxParser');
      const userOnly='<html><body><div class="mb-4"><b>USER:</b><div class="break-words">采用我写的正文：<br>我的正文。</div></div></body></html>';
      assert.equal(isLikelyChatboxHtml(userOnly),true);assert.equal(parseChatboxHtml(userOnly).messages[0].content,'采用我写的正文：\n我的正文。');
      assert.equal(stripHtmlToText('<div>```python\n  x=1\n\n\n  y=2\n```</div>'), '```python\n  x=1\n\n\n  y=2\n```');
      const { splitIntoChapters } = require('../src/main/import/fileParser');
      for (const source of [content, '前置。\n# 第一章 起点\n甲。\n# 第二章 结尾\n乙。\n', '```md\n第一章 假标题\n甲。\n第二章 假标题\n```\n尾声。', '# 大卷\n## 第一章 起点\n甲。\n### 第二章 子标题\n乙。']) {
        const chapters = splitIntoChapters(source); assert.equal(chapters.map(ch => ch.content).join(''), source); assert.ok(chapters.every(ch => ch.confident === false));
      }
    });
    const { sourceMessages, batchesFor, applySelection, selectFinalDraft } = require('../src/main/import/chatboxSelection');
    const transcript = { title: '跨批', messages: [
      { role: 'user', content: '采用旧稿。' }, { role: 'assistant', content: '开场正文。\n## 插曲甲\n```代码\n时间：不要删。\n```\n' },
      { role: 'user', content: '重写旧稿，采用新稿。' }, { role: 'assistant', content: '新稿正文。' },
      { role: 'user', content: '撤回新稿，恢复旧稿。' }, { role: 'user', content: '追加我写的正文：\n我的正文。' },
    ] };
    const evidence = (messageId, quote) => [{ messageId, quote }];
    const candidate = (id, messageId, fromLine, toLine) => ({ id, title: '本章', spans: [{ messageId, fromLine, toLine }] });
    const decide = (action, candidateId, replaces, messageId, quote) => ({ action, candidateId, replaces, evidence: evidence(messageId, quote) });
    const outputs = [
      { candidates: [candidate('old', 'm2', 1, 5)], decisions: [decide('select', 'old', [], 'm1', '采用旧稿。')], unresolved: [] },
      { candidates: [candidate('new', 'm4', 1, 1)], decisions: [decide('select', 'new', ['old'], 'm3', '重写旧稿，采用新稿。')], unresolved: [] },
      { candidates: [candidate('user', 'm6', 2, 2)], decisions: [decide('restore', 'old', ['new'], 'm5', '撤回新稿，恢复旧稿。'), decide('select', 'user', [], 'm6', '追加我写的正文：')], unresolved: [] },
    ];
    const messages = sourceMessages(transcript);
    await test('global selection replaces then restores original across batches including user prose', async () => {
      let ledger = { candidates: new Map(), active: [], decisions: [], unresolved: [] };
      for (let i = 0; i < 3; i++) ledger = applySelection(ledger, outputs[i], messages, batchesFor(messages.slice(i * 2, i * 2 + 2))[0]);
      assert.deepEqual(ledger.active, ['old', 'user']);
      const allAtOnce=applySelection({candidates:new Map(),active:[],decisions:[],unresolved:[]},{candidates:outputs.flatMap(output=>output.candidates),decisions:outputs.flatMap(output=>output.decisions),unresolved:[]},messages,batchesFor(messages)[0]);
      assert.deepEqual(allAtOnce.active,['old','user']);
      assert.equal(ledger.candidates.get('old').content, transcript.messages[1].content);
      const result = await selectFinalDraft(transcript, async () => ({ candidates: [candidate('old', 'm2', 1, 5)], decisions: [decide('select', 'old', [], 'm1', '采用旧稿。')], unresolved: [] }));
      assert.equal(result.chapters[0].content, transcript.messages[1].content); assert.equal(result.selectionAudit.sources.length, 6);
    });
    await test('restoring a retracted earlier chapter preserves narrative position before later chapters', async () => {
      const batch=batchesFor(messages)[0];
      let ledger=applySelection({candidates:new Map(),active:[],decisions:[],unresolved:[]},outputs[0],messages,batch);
      ledger=applySelection(ledger,{candidates:[candidate('later','m6',2,2)],decisions:[decide('select','later',[],'m6','追加我写的正文：')],unresolved:[]},messages,batch);
      ledger=applySelection(ledger,{candidates:[],decisions:[decide('retract','old',[],'m5','撤回新稿，恢复旧稿。')],unresolved:[]},messages,batch);
      assert.deepEqual(ledger.active,['later']);
      ledger=applySelection(ledger,{candidates:[],decisions:[decide('restore','old',[],'m5','撤回新稿，恢复旧稿。')],unresolved:[]},messages,batch);
      assert.deepEqual(ledger.active,['old','later']);
    });
    await test('version lineage remains valid after withdrawal while never-adopted references fail', async () => {
      const batch=batchesFor(messages)[0];
      let ledger=applySelection({candidates:new Map(),active:[],decisions:[],unresolved:[]},outputs[0],messages,batch);
      ledger=applySelection(ledger,outputs[1],messages,batch);
      ledger=applySelection(ledger,{candidates:[],decisions:[decide('retract','new',[],'m5','撤回新稿，恢复旧稿。'),decide('restore','old',['new'],'m5','撤回新稿，恢复旧稿。')],unresolved:[]},messages,batch);
      assert.deepEqual(ledger.active,['old']);assert.deepEqual(ledger.decisions.at(-1).replaces,['new']);
      const neverAdopted=candidate('unused','m6',2,2);
      const bad={candidates:[neverAdopted],decisions:[decide('restore','new',['unused'],'m5','撤回新稿，恢复旧稿。')],unresolved:[]};
      assert.throws(()=>applySelection(ledger,bad,messages,batch),error=>error.code==='chatbox_selection_invalid');
      assert.deepEqual(ledger.active,['old']);
      // A revision can inherit the original slot even after a request-only
      // batch withdrew the old version before the revised prose arrived.
      ledger=applySelection(ledger,{candidates:[candidate('later','m6',2,2)],decisions:[decide('select','later',[],'m6','追加我写的正文：'),decide('retract','old',[],'m3','重写旧稿，采用新稿。')],unresolved:[]},messages,batch);
      ledger=applySelection(ledger,{candidates:[],decisions:[decide('select','new',['old'],'m3','重写旧稿，采用新稿。')],unresolved:[]},messages,batch);
      assert.deepEqual(ledger.active,['new','later']);
    });
    await test('actual sequential extraction keeps a long single-line draft and its UTF16 source ranges intact', async () => {
      const prose='甲😀'.repeat(24000); const source={messages:[{role:'user',content:'采用下面全部正文。'},{role:'assistant',content:prose}]};
      let spans=[],active=null,calls=0;
      const result=await selectFinalDraft(source,async prompt=>{
        calls++;
        const marker='当前来源（text 保留原始行，包括换行）：';
        const batch=JSON.parse(prompt.slice(prompt.lastIndexOf(marker)+marker.length));
        const lines=batch.filter(line=>line.messageId==='m2');
        if(!lines.length)return {candidates:[],decisions:[],unresolved:[]};
        spans=[...spans,{messageId:'m2',fromLine:lines[0].line,toLine:lines.at(-1).line}];
        const id='part'+calls; const replaces=active?[active]:[];active=id;
        return {candidates:[{id,title:'同一章',spans}],decisions:[decide('select',id,replaces,'m1','采用下面全部正文。')],unresolved:[]};
      });
      assert.ok(calls>1);assert.equal(result.chapters.length,1);assert.equal(result.chapters[0].content,prose);
      const selected=result.selectionAudit.candidates.find(item=>item.id===active);
      assert.equal(selected.sourceRanges.map(range=>prose.slice(range.startUtf16,range.endUtf16)).join(''),prose);
    });
    await test('instruction-only batch retracts; invalid evidence, duplicate spans and unknown restore fail atomically', async () => {
      let ledger = applySelection({ candidates: new Map(), active: [], decisions: [], unresolved: [] }, outputs[0], messages, batchesFor(messages)[0]);
      const before = [...ledger.active];
      assert.throws(() => applySelection(ledger, { candidates: [], decisions: [decide('restore', 'unknown', [], 'm5', '撤回新稿，恢复旧稿。')], unresolved: [] }, messages, batchesFor(messages)[0]));
      assert.throws(() => applySelection(ledger, { candidates: [], decisions: [decide('retract', 'old', [], 'm5', '恢复新稿')], unresolved: [] }, messages, batchesFor(messages)[0]));
      assert.deepEqual(ledger.active, before);
      ledger = applySelection(ledger, { candidates: [], decisions: [decide('retract', 'old', [], 'm3', '重写旧稿，采用新稿。')], unresolved: ['等待修正版'] }, messages, batchesFor(messages.slice(2, 3))[0]);
      assert.deepEqual(ledger.active, []);
      assert.throws(() => applySelection(ledger, { candidates: [], decisions: [], unresolved: [] }, messages, batchesFor(messages)[0]));
      await assert.rejects(selectFinalDraft(transcript, async () => ({ candidates: [], decisions: [], unresolved: ['版本不明'] })), e => e.code === 'chatbox_selection_unresolved');
    });
    await test('AI merge blank, malformed and unresolved outputs never invent a selection', async () => {
      const service = require('../src/main/codex-runtime').getCodexSessionService(); const old = service.runOneShot;
      const { aiMerge } = require('../src/main/import/aiMerge');
      try {
        for (const text of ['', '{}', '{"status":"merged","content":""}', '{"status":"unresolved","reason":"不确定"}', '导入版本']) {
          service.runOneShot = async () => ({ text }); await assert.rejects(aiMerge('导入版', '现有版', 'style', '保留现有版，不采用导入版'), e => e.code.startsWith('merge_output_'));
        }
        service.runOneShot = async () => ({ text: JSON.stringify({ status: 'merged', content: '现有版' }) });
        assert.equal(await aiMerge('导入版', '现有版', 'style', '保留现有版，不采用导入版'), '现有版');
        service.runOneShot=async()=>({text:JSON.stringify({status:'keep_existing',content:null})});
        assert.equal(await aiMerge('导入版：城门关闭。','现有版：城门开放。','style','原样保留现有版'),'现有版：城门开放。');
        service.runOneShot=async()=>({text:JSON.stringify({status:'keep_imported',content:null})});
        assert.equal(await aiMerge('  原文\n', '其他正文', 'style', '原样保留导入版'), '  原文\n');
        service.runOneShot=async()=>({text:JSON.stringify({status:'keep_existing',content:'偷偷改写'})});
        await assert.rejects(aiMerge('甲。','乙。','style','保留现有版'),error=>error.code==='merge_output_invalid');

      } finally { service.runOneShot = old; }
    });
    await test('unrecoverable extraction persists full raw output and original source for the actual pre-staging entry', async () => {
      const service=require('../src/main/codex-runtime').getCodexSessionService(); const old=service.runOneShot;
      const raw='{"candidates":['+'尾部完整保留'.repeat(4000);
      service.runOneShot=async()=>({text:raw});
      try {
        await assert.rejects(extractor.extractFinalDraftFromChatbox(transcript), asyncError => {
          assert.equal(asyncError.code,'chatbox_json_unrecoverable'); assert.ok(asyncError.recovery.diagnosticFile); return true;
        });
        const files=await fs.readdir(path.join(root,'data','import-diagnostics'));
        const saved=JSON.parse(await fs.readFile(path.join(root,'data','import-diagnostics',files[0]),'utf8'));
        assert.equal(saved.recovery.rawOutput,raw);assert.deepEqual(saved.source,transcript);
      } finally {service.runOneShot=old;}
    });
    await test('body count excludes structured frontmatter and headings, retains narrative prefixes', async () => {
      const { bodyChineseCharacterCount: count, chineseCharacterCount } = require('../src/main/mcp/novelResources');
      const text = '时间：他已经记不清那天究竟发生了什么。\n天气：她没有抬头。';
      assert.equal(count(text), chineseCharacterCount(text));
      assert.equal(count('---\ntitle: 元数据\ntime: 夜晚\n---\n# 标题\n' + text), chineseCharacterCount(text));
      assert.equal(count('---\n时间：这是小说正文。\n---'), chineseCharacterCount('时间：这是小说正文。'));
      assert.equal(count('---\ntitle: 标题\n这行仍是小说正文。\n---'), chineseCharacterCount('title: 标题这行仍是小说正文。'));
    });
    console.log(`design-boundaries: ok (${total} scenarios)`);
  } finally { await require('../src/main/codex-runtime').disposeCodexSessionService(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
