'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function runManualDraftsUi(win) {
  win.webContents.on('console-message', event => { if (event.level >= 2) console.log('RENDERER', event.message); });
  const data = require('../src/main/store/novelData'), novels = require('../src/main/store/novels');
  const drafts = require('../src/main/store/manualDrafts');
  const out = path.resolve(process.env.MANA_MANUAL_DRAFTS_ARTIFACT_ROOT || 'artifacts/data-import-safety-audit/manual-drafts-2026-10-20', 'ui');
  assert.equal(win.isVisible(), false);
  assert.equal(win.webContents.isAudioMuted(), true);
  await fs.mkdir(out, { recursive: true });
  const root = process.env.MANA_USER_DATA_ROOT;
  const a = await novels.createNovel({ title: '草稿甲', dir: path.join(root, 'qa-a') });
  const b = await novels.createNovel({ title: '草稿乙', dir: path.join(root, 'qa-b') });
  const card = { id: 'person-a', name: '甲', aliases: ['Bond, James Bond'], attributes: { 秘密: { 事实: '钥匙在船上', 来源: '亲眼所见' }, 级别: 3 }, skins: [{ scenario: '雨夜', custom: '应保留' }] };
  const imported = { id: 'e1', timestamp: '第二天上午', title: '交接', event: '乙交出钥匙', type: 'plot', importance: 'major', involvedCharacters: ['乙'], evidence: '原文' };
  for (const entry of [a, b]) { await data.writeCharacter(entry.dir, { ...card, name: entry === a ? '甲' : '乙' }); await data.writeChapterWithMeta(entry.dir, 'chapter-001.md', entry === a ? '甲当前正文' : '乙当前正文', {}); }
  await data.upsertAsset(a.dir, { id: 'key', name: '重要钥匙' });
  await require('../src/main/store/projectTransactions').writeFile(path.join(a.dir, 'timeline/events.jsonl'), JSON.stringify(imported) + '\n');
  const r1 = await data.createChapterRevision(a.dir, 'chapter-001.md', '历史旧稿', {}, { source: 'autosave', revisionLabel: '旧快照' });
  const js = async (fn, ...args) => { const result = await win.webContents.executeJavaScript(`(async()=>{try{return await (${fn.toString()})(...${JSON.stringify(args)});}catch(error){return {__testError:error.stack||String(error)};}})()`); if(result?.__testError) throw new Error(result.__testError); return result; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, label) => { const until = Date.now() + 18000; while (Date.now() < until) { if (await fn()) return; await sleep(70); } throw new Error(label); };
  const click = selector => js(s => { const el = document.querySelector(s); if (!el) throw new Error('missing ' + s); el.click(); }, selector);
  const shot = async name => { await sleep(180); await fs.writeFile(path.join(out, name + '.png'), (await win.capturePage()).toPNG()); };
  let expectedNovelId;
  const open = async label => {
    const type = {'角色卡':'characters','资产/物品':'assets','时间线':'timeline','大纲':'outline'}[label];
    await wait(() => js(label => !!document.querySelector(`button[title="在编辑器中打开${label}"]`), label), 'data entry missing');
    await click(`button[title="在编辑器中打开${label}"]`);
    await wait(() => js((type,id) => !!document.querySelector(`[data-resource-type="${type}"][data-project-id="${id}"]`),type,expectedNovelId),'bound data tab not loaded');
  };

  const text = () => js(() => document.querySelector('[data-testid="data-tab-editor-textarea"]')?.value);
  const input = value => js(value => { const el = document.querySelector('[data-testid="data-tab-editor-textarea"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const edit = async () => { await click('[data-testid="data-tab-edit"]'); await wait(() => js(() => !!document.querySelector('[data-testid="data-tab-editor-textarea"]')), 'editor missing'); };
  const save = async () => { await click('[data-testid="data-tab-save"]'); await wait(() => js(() => !!document.querySelector('[data-testid="data-tab-edit"]')), 'save did not finish'); };
  const switchTo = async id => { await click('[data-testid="workspace-switcher-trigger"]'); await wait(() => js(id => !!document.querySelector(`[data-novel-id="${id}"] [data-testid="switch-novel"]`), id), 'project missing'); await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`); await wait(async () => (await require('../src/main/store/appConfig').load()).lastNovelId === id, 'switch incomplete'); await wait(() => js(() => !document.querySelector('[data-testid="data-tab-editor-textarea"]') && !document.querySelector('[data-testid="chapter-history-panel"]')), 'previous project UI not reset'); await sleep(500); expectedNovelId = id; };
  const originalCommit = drafts.commitManualDraft;
  let checks = 0;
  const pass = name => { checks++; console.log('TEST_PASS manual_drafts_ui ' + name); };
  async function settleReplies() {
    // Let the IPC reply and React updates settle before opening the real editor.
    await new Promise(resolve => setImmediate(resolve));
    await js(async () => {
      await window.mana.novel.active();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
  }
  const writeCard = card => js((id, card) => window.mana.novel.writeCharacter(id, card), a.id, card);
  async function checkCharacterRefresh() {
    const toggle = () => js(() => document.querySelector('button[title="在编辑器中打开角色卡"]').previousElementSibling.click());
    const shown = name => js(name => document.querySelector('[data-character-preview="concurrent"]')?.innerText.includes(name)
      && !!document.querySelector(`[aria-label="编辑角色卡 ${name}"]`), name);
    const original = data.listCharacters;
    let release;
    data.listCharacters = async (...args) => {
      const result = await original(...args);
      if (!release && args[0] === a.dir) await new Promise(resolve => { release = resolve; });
      return result;
    };
    try {
      await toggle();
      await wait(() => !!release, 'sidebar read not held');
      await toggle();
      await wait(() => js(() => !document.querySelector('button[title="在编辑器中打开角色卡"]').parentElement.nextElementSibling),
        'character preview not collapsed');
      await writeCard({ id: 'concurrent', name: '折叠期间更新' });
      await toggle();
      await wait(() => shown('折叠期间更新'), 'reopened preview or tab not updated');
      await writeCard({ id: 'concurrent', name: '展开期间更新' });
      await wait(() => shown('展开期间更新'), 'open preview or tab not updated');
    } finally {
      data.listCharacters = original;
      release?.();
    }
    await settleReplies();
    assert.equal(await shown('展开期间更新'), true, 'late preview overwrote the latest character');
    pass('character_preview_and_tab_follow_writes_across_collapse_and_late_read');
  }
  async function checkOutlines() {
    const volume = 'volume-002', section = volume + '/section-003';
    const files = { notes: '000-notes.md', legacy: 'main.md', master: 'outline.md',
      volume: volume + '/outline.md', section: section + '/outline.md', chapter: section + '/chapter-004.md' };
    const file = (project, key) => path.join(project.dir, 'outlines', files[key]);
    const fixture = name => ({
      notes: name + '的无关笔记', legacy: name + '的旧总纲',
      volume: '# ' + name + '卷\n从海边出发', section: '# ' + name + '节\n登上渡船',
      chapter: '# ' + name + '章\n雨中靠岸',
    });
    const first = fixture('甲'), second = { ...fixture('乙'), master: '乙的规范总纲' };
    for (const [project, contents] of [[a, first], [b, second]]) {
      await fs.mkdir(path.dirname(file(project, 'chapter')), { recursive: true });
      for (const [key, value] of Object.entries(contents)) await fs.writeFile(file(project, key), value);
    }
    const checkFiles = async () => {
      for (const [project, contents] of [[a, first], [b, second]]) {
        for (const [key, expected] of Object.entries(contents)) {
          assert.equal(await fs.readFile(file(project, key), 'utf8'), expected, project.title + ' ' + files[key]);
        }
      }
    };
    const preview = () => js(() => document.querySelector('button[title="在编辑器中打开大纲"]')
      .parentElement.nextElementSibling?.innerText.trim());
    const checkMaster = async (expected, name) => {
      await js(() => document.querySelector('button[title="在编辑器中打开大纲"]').previousElementSibling.click());
      await wait(async () => [...Object.values(first), ...Object.values(second)].includes(await preview()),
        'outline sidebar did not finish loading the fixture');
      assert.equal(await preview(), expected, 'sidebar must show the authoritative master outline');
      await open('大纲');
      await edit();
      assert.equal(await text(), expected, 'editor and sidebar must read the same master outline');
      await shot(name);
    };
    const outlineEdit = '[data-testid="data-tab-edit"][data-resource-type="outline"][data-project-id="' + a.id + '"]';
    const select = label => js((selector, label) => {
      const pane = document.querySelector(selector).parentElement.nextElementSibling;
      // The chapter wrapper has the same text as the row. Only the row owns its marker.
      const marks = [...pane.querySelectorAll('span')].filter(mark => mark.parentElement.textContent.trim() === label);
      if (marks.length !== 1) throw new Error('expected one outline row for ' + label + ', found ' + marks.length);
      marks[0].parentElement.click();
    }, outlineEdit, label);
    const displayed = value => wait(() => js((selector, value) => {
      const edit = document.querySelector(selector);
      return edit && !edit.disabled && edit.parentElement.nextElementSibling.lastElementChild.textContent === value;
    }, outlineEdit, value), 'outline not displayed: ' + value);
    const selectChapterBeforeVolumeReturns = async () => {
      // Hold only the completed reply, after the real project read releases its lock.
      const read = novels.withRegisteredNovel;
      let release;
      novels.withRegisteredNovel = async (...args) => {
        const result = await read(...args);
        if (!release && args[0] === a.id && result?.level === 'volume' && result.text === first.volume) {
          await new Promise(resolve => { release = resolve; });
        }
        return result;
      };
      try {
        await select('[V] 甲卷');
        await wait(() => !!release && js(selector => document.querySelector(selector)?.disabled, outlineEdit),
          'editing not blocked during volume read');
        await select('[C] 甲章');
        await displayed(first.chapter);
      } finally {
        novels.withRegisteredNovel = read;
        release?.();
      }
      await settleReplies();
    };
    const update = async key => {
      first[key] += '（甲手改）';
      await input(first[key]);
      await save();
      await checkFiles();
      if (key === 'legacy' || key === 'master') {
        await wait(async () => await preview() === first[key], 'open sidebar did not refresh after saving ' + files[key]);
        await displayed(first[key]);
        await shot('outline-refreshed-' + key);
      }
    };

    await checkMaster(first.legacy, 'outline-legacy');
    await update('legacy');
    await assert.rejects(fs.stat(file(a, 'master')), { code: 'ENOENT' });
    await switchTo(b.id);
    first.master = '甲的规范总纲';
    await fs.writeFile(file(a, 'master'), first.master);
    await switchTo(a.id);
    await checkMaster(first.master, 'outline-canonical');
    await update('master');
    pass('authoritative_legacy_and_canonical_outline_sidebar_edit_and_disk');

    // Another client changes the host selection, without switching this editor.
    const config = require('../src/main/store/appConfig');
    await config.save({ lastNovelId: b.id, lastNovelDir: b.dir });
    try {
      assert.equal(await js(async () => (await window.mana.novel.active()).id), b.id);
      await select('[V] 甲卷');
      await displayed(first.volume);
      for (const [label, key] of [['[S] 甲节', 'section'], ['[C] 甲章', 'chapter']]) {
        if (key === 'chapter') await selectChapterBeforeVolumeReturns();
        else await select(label);
        await displayed(first[key]);
        await edit();
        assert.equal(await text(), first[key]);
        await update(key);
        await open('资产/物品');
        await open('大纲');
        await select(label);
        await displayed(first[key]);
        await shot('outline-saved-' + key);
      }
      await select('[#] 总大纲');
      await displayed(first.master);
      await checkFiles();
      pass('late_volume_reply_cannot_replace_selected_chapter_or_its_save_target');
      pass('outline_hierarchy_save_and_reopen_stays_with_visible_project');

      // A real read failure must not turn an empty-state label into a draft.
      const chapter = file(a, 'chapter');
      await fs.rename(chapter, chapter + '.held');
      try {
        await fs.mkdir(chapter);
        await select('[C] 甲章');
        await wait(() => js(selector => {
          const edit = document.querySelector(selector);
          return edit?.disabled && !!edit.parentElement.nextElementSibling.querySelector('[role="alert"]')?.innerText.trim();
        }, outlineEdit), 'failed outline remained editable');
        await click(outlineEdit);
        assert.equal(await js(() => !!document.querySelector('[data-testid="data-tab-editor-textarea"]')), false);
        await shot('outline-read-error');
      } finally {
        await fs.rmdir(chapter);
        await fs.rename(chapter + '.held', chapter);
      }
      await select('[C] 甲章');
      await displayed(first.chapter);
      await checkFiles();
      pass('outline_read_error_blocks_edit_until_successful_retry');
    } finally {
      await config.save({ lastNovelId: a.id, lastNovelDir: a.dir });
    }
  }
  try {
    await win.webContents.reload();
    await wait(() => js(() => !!document.querySelector('[data-testid="workspace-switcher-trigger"]')), 'workspace missing');
    await switchTo(a.id);
    await checkOutlines();
    await open('角色卡'); await edit();
    let draft = JSON.parse(await text()); draft[0].name = '甲手改'; const draftText = JSON.stringify(draft, null, 2); await input(draftText);
    await open('资产/物品'); await edit(); assert.equal(JSON.parse(await text())[0].id, 'key'); await save();
    assert.equal((await data.listAssets(a.dir))[0].id, 'key');
    await open('角色卡'); assert.equal(await text(), draftText); await shot('draft-return-from-assets'); pass('switch_type_retains_original_draft_without_cross_resource_write');
    await switchTo(b.id); await open('角色卡'); await edit(); assert.equal(JSON.parse(await text())[0].name, '乙'); await save();
    await switchTo(a.id); await open('角色卡'); assert.equal(await text(), draftText); pass('project_switch_keeps_independent_drafts');
    await data.writeCharacter(a.dir, { id: 'concurrent', name: '并发新角色' });
    await save(); assert.equal((await data.readCharacter(a.dir, 'person-a')).name, '甲手改'); assert.equal((await data.readCharacter(a.dir, 'concurrent')).name, '并发新角色'); pass('concurrent_addition_survives_advanced_save');
    await edit(); const beforeConflict = JSON.parse(await text()); beforeConflict.find(c => c.id === 'person-a').name = '本地冲突草稿'; await input(JSON.stringify(beforeConflict));
    await writeCard({ ...await data.readCharacter(a.dir, 'person-a'), name: '并发正式版本' });
    await wait(() => js(() => document.querySelector('[data-testid="data-tab-editor"]')?.innerText.includes('资料已被其他任务更新')), 'draft not warned about another write');
    await click('[data-testid="data-tab-save"]'); await wait(() => js(() => document.body.innerText.includes('保存失败') && document.body.innerText.includes('草稿已保留')), 'conflict feedback missing');
    assert.equal(JSON.parse(await text()).find(c => c.id === 'person-a').name, '本地冲突草稿'); assert.equal((await data.readCharacter(a.dir, 'person-a')).name, '并发正式版本'); await shot('conflict-retains-draft'); pass('conflict_preserves_disk_and_editable_draft');
    await js(() => [...document.querySelectorAll('[data-testid="data-tab-editor"] button')].find(b => b.textContent === '取消').click());
    await wait(() => js(() => !!document.querySelector('[data-testid="data-tab-edit"]')), 'cancel missing');
    await checkCharacterRefresh();
    // No-input form roundtrip exercises actual dialog callbacks and host CAS.
    const baselineCard = await data.readCharacter(a.dir, 'person-a');
    await wait(() => js(() => !!document.querySelector('[aria-label="编辑角色卡 并发正式版本"]')), 'latest character not displayed after cancel');
    await click('[aria-label="编辑角色卡 并发正式版本"]');
    await writeCard({ ...await data.readCharacter(a.dir, 'concurrent'), externalNote: '另一任务新增的邻项字段' });
    await wait(() => js(() => [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes('资料已被其他任务更新'))),
      'form not warned about another write');
    assert.equal(await js(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存角色卡')?.disabled),false,'event notification must not lock the recoverable form');
    await js(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '保存角色卡').click());
    await wait(() => js(() => !document.querySelector('input[name="character-origin"]')), 'form did not close'); assert.deepEqual(await data.readCharacter(a.dir, 'person-a'), baselineCard); pass('form_no_input_roundtrip_preserves_all_structured_values');
    await open('角色卡'); await edit(); const atomicBaseline = await data.listCharacters(a.dir);
    const atomicDraft = JSON.parse(await text()).map(c => ({...c, atomicNote:'用户明确新增'})); await input(JSON.stringify(atomicDraft));
    const originalWrite = data.writeCharacter; let writeCount = 0;
    data.writeCharacter = async (...args) => { if(++writeCount === 2) throw new Error('fixture second card failure'); return originalWrite(...args); };
    await click('[data-testid="data-tab-save"]'); await wait(() => js(() => document.body.innerText.includes('fixture second card failure')), 'partial failure feedback missing');
    data.writeCharacter = originalWrite; assert.deepEqual(await data.listCharacters(a.dir), atomicBaseline); assert.equal(JSON.parse(await text())[0].atomicNote,'用户明确新增');
    await shot('partial-failure-retains-draft'); await save(); assert.equal((await data.listCharacters(a.dir)).every(c=>c.atomicNote==='用户明确新增'),true); pass('partial_write_failure_rolls_back_and_same_draft_retries');
    const legacyZero = { ...imported, id: 0 };
    await require('../src/main/store/projectTransactions').writeFile(path.join(a.dir, 'timeline/events.jsonl'), JSON.stringify(legacyZero) + '\n');
    await open('时间线'); await edit(); await save(); assert.deepEqual(await data.listTimeline(a.dir), [legacyZero]); await shot('imported-timeline-noop'); pass('imported_timeline_noop_save_preserves_facts_and_sources');
    await data.appendTimelineEvent(a.dir,{id:'e2',description:'第二个事件'});
    await open('资产/物品'); await open('时间线'); await edit();
    const reorderedTimeline=JSON.parse(await text()).reverse();
    reorderedTimeline.find(event=>event.id===0).event='乙交出钥匙（手改）';
    await input(JSON.stringify(reorderedTimeline)); await save();
    const savedTimeline=await data.listTimeline(a.dir);
    assert.deepEqual(savedTimeline.map(event=>event.id),['e2',0]);
    assert.equal(savedTimeline.find(event=>event.id===0).event,'乙交出钥匙（手改）');
    assert.equal(savedTimeline.find(event=>event.id===0).evidence,'原文');
    const diskTimeline=(await fs.readFile(path.join(a.dir,'timeline/events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(typeof diskTimeline.find(event=>event.id===0).id,'number');
    pass('numeric_zero_timeline_edit_and_reordering_preserves_legacy_type_and_sources');

    await open('角色卡'); await edit(); const delayed = JSON.parse(await text()); delayed.find(c => c.id === 'person-a').name = '保存中旧稿'; await input(JSON.stringify(delayed));
    let release, entered = false; drafts.commitManualDraft = async (...args) => { entered = true; await new Promise(r => { release = r; }); return originalCommit(...args); };
    await click('[data-testid="data-tab-save"]'); await wait(() => entered, 'delayed save not entered');
    delayed.find(c => c.id === 'person-a').name = '保存中新增输入'; await input(JSON.stringify(delayed)); release();
    await wait(async () => (await data.readCharacter(a.dir, 'person-a')).name === '保存中旧稿', 'old submission not saved');
    await wait(() => js(() => document.querySelector('[data-testid="data-tab-save"]')?.disabled === false), 'saving remained');
    assert.equal(await js(() => !!document.querySelector('[data-testid="data-tab-editor"] .text-amber-300')), false, 'own save incorrectly reported as an external write');
    assert.equal(JSON.parse(await text()).find(c => c.id === 'person-a').name, '保存中新增输入'); drafts.commitManualDraft = originalCommit;
    await save(); assert.equal((await data.readCharacter(a.dir, 'person-a')).name, '保存中新增输入'); pass('save_receipt_preserves_new_input_and_advances_baseline');
    // History preview is immutable even when another autosave arrives after selection.
    await click('[data-chapter-file="chapter-001.md"]'); await wait(() => js(() => window.__manaChapterEditorView?.state.doc.toString() === '甲当前正文'), 'chapter missing');
    await js(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '历史').click());
    await wait(() => js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].some(b => b.querySelector('.truncate')?.textContent === '旧快照')), 'history missing');
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.querySelector('.truncate')?.textContent === '旧快照').click());
    await wait(() => js(() => document.querySelector('[data-testid="chapter-history-panel"]')?.innerText.includes('历史旧稿')), 'preview missing');
    await data.createChapterRevision(a.dir, 'chapter-001.md', '历史新稿', {}, { source: 'autosave' });
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本').click());
    await wait(async () => await data.readChapter(a.dir, 'chapter-001.md') === '历史旧稿', 'restored wrong preview');
    await wait(() => js(() => window.__manaChapterEditorView?.state.doc.toString() === '历史旧稿'), 'restored content missing'); await shot('history-immutable-preview-restored'); pass('history_preview_restores_approved_immutable_snapshot');
    assert.equal((await data.readChapterRevision(a.dir, 'chapter-001.md', r1.id)).content, '历史旧稿');
    // A late load belongs to the unmounted resource, never to the new tab.
    const originalList = data.listCharacters; let loadRelease, loadingEntered = false;
    data.listCharacters = async (...args) => { const value = await originalList(...args); if (args[0] === a.dir && !loadingEntered) { loadingEntered = true; await new Promise(r => { loadRelease = r; }); } return value; };
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '关闭').click());
    await click('button[title="在编辑器中打开角色卡"]'); await wait(() => loadingEntered, 'late character load not entered');
    await open('资产/物品'); loadRelease(); data.listCharacters = originalList;
    await sleep(150); assert.equal(await js(() => !!document.querySelector('[data-testid="data-tab-editor-textarea"]')), false);
    await edit(); assert.equal(JSON.parse(await text())[0].id, 'key'); await save(); pass('late_load_cannot_overwrite_other_resource');
    // A receipt arriving while another project is active belongs to its origin.
    await open('角色卡'); await edit(); const late = JSON.parse(await text()); late.find(c => c.id === 'person-a').name = '迟到保存'; await input(JSON.stringify(late));
    // Delaying commitManualDraft itself holds A's identity lock, which the
    // chapter flush before switching may also need. Hold only its real receipt.
    const registered = novels.withRegisteredNovel;
    let deliver;
    novels.withRegisteredNovel = async (...args) => {
      const result = await registered(...args);
      if (!deliver && args[0] === a.id && result?.committed && result.dataType === 'characters') {
        await new Promise(resolve => { deliver = resolve; });
      }
      return result;
    };
    try {
      await click('[data-testid="data-tab-save"]');
      await wait(() => !!deliver, 'character save did not commit');
      assert.equal((await data.readCharacter(a.dir, 'person-a')).name, '迟到保存');
      assert.equal(await js(() => document.querySelector('[data-testid="data-tab-save"]')?.disabled), true);
      await switchTo(b.id);
      await open('角色卡');
      await edit();
      const otherText = await text();
      assert.equal(JSON.parse(otherText).find(c => c.id === 'person-a').name, '乙');
      deliver();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(await js(async () => (await window.mana.novel.active()).id), b.id);
      assert.equal(await text(), otherText);
      assert.equal((await data.readCharacter(b.dir, 'person-a')).name, '乙');
    } finally {
      novels.withRegisteredNovel = registered;
      deliver?.();
    }
    await switchTo(a.id);
    await open('角色卡');
    await wait(() => js(() => !document.querySelector('[data-testid="data-tab-editor-textarea"]')
      && !!document.querySelector('[aria-label="编辑角色卡 迟到保存"]')), 'late receipt not reconciled on return');
    assert.equal((await data.readCharacter(a.dir, 'person-a')).name, '迟到保存');
    pass('late_save_receipt_reconciles_origin_without_clearing_other_project');
    // History selection races and target CAS use real IPC handlers.
    await click('[data-chapter-file="chapter-001.md"]'); await wait(() => js(() => !!window.__manaChapterEditorView), 'chapter editor missing');
    const r2 = await data.createChapterRevision(a.dir, 'chapter-001.md', '第二个明确预览', {}, { revisionLabel: '新快照' });
    await js(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '历史').click());
    await wait(() => js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].some(b => b.querySelector('.truncate')?.textContent === '新快照')), 'new history missing');
    const originalRead = data.readChapterRevision; let previewRelease, previewEntered = false;
    data.readChapterRevision = async (...args) => { const value = await originalRead(...args); if (args[2] === r1.id && !previewEntered) { previewEntered = true; await new Promise(r => { previewRelease = r; }); } return value; };
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.querySelector('.truncate')?.textContent === '旧快照').click()); await wait(() => previewEntered, 'preview not delayed');
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.querySelector('.truncate')?.textContent === '新快照').click());
    await wait(() => js(() => document.querySelector('[data-testid="chapter-history-panel"]')?.innerText.includes('第二个明确预览')), 'second preview missing'); previewRelease(); data.readChapterRevision = originalRead;
    await sleep(150);
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本').click());
    await wait(async () => await data.readChapter(a.dir, 'chapter-001.md') === '第二个明确预览', 'late preview replaced selection'); pass('late_history_preview_does_not_replace_selected_snapshot');
    await wait(() => js(() => document.querySelector('[data-testid="chapter-history-panel"]')?.innerText.includes('选择一个历史版本查看差异')), 'history refresh missing');
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.querySelector('.truncate')?.textContent === '旧快照').click());
    await wait(() => js(() => ![...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本')?.disabled), 'preview not ready');
    await data.writeChapterWithMeta(a.dir, 'chapter-001.md', '另一客户端的新正文', {});
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本').click());
    await wait(() => js(() => document.querySelector('[data-testid="chapter-history-panel"]')?.innerText.includes('snapshot mismatch')), 'restore conflict missing');
    assert.equal(await data.readChapter(a.dir, 'chapter-001.md'), '另一客户端的新正文'); await shot('history-target-conflict'); pass('history_restore_rejects_concurrent_target_change');
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '关闭').click());
    await js(()=>{const view=window.__manaChapterEditorView;view.focus();view.dispatch({selection:{anchor:0,head:view.state.doc.length}});});
    await win.webContents.insertText('冲突恢复前的本地草稿');
    await win.webContents.sendInputEvent({type:'keyDown',keyCode:'S',modifiers:[process.platform==='darwin'?'meta':'control']});
    await win.webContents.sendInputEvent({type:'keyUp',keyCode:'S'});
    await wait(()=>js(()=>!!document.querySelector('[data-testid="editor-save-conflict"]')),'explicit target refresh conflict missing');
    await js(()=>[...document.querySelectorAll('[data-testid="editor-save-conflict"] button')].find(b=>b.textContent==='使用磁盘版本').click());
    await wait(() => js(() => window.__manaChapterEditorView?.state.doc.toString() === '另一客户端的新正文'), 'latest chapter not loaded');
    pass('history_conflict_recovers_through_explicit_disk_choice');
    await js(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '历史').click());
    await wait(() => js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].some(b => b.querySelector('.truncate')?.textContent === '旧快照')), 'old revision missing');
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.querySelector('.truncate')?.textContent === '旧快照').click());
    await wait(() => js(() => ![...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本')?.disabled), 'restore preview not ready');
    const originalRestore = data.restoreChapterRevision; let restoreRelease, restoreEntered = false, restoredDone = false;
    data.restoreChapterRevision = async (...args) => { restoreEntered = true; await new Promise(r=>{restoreRelease=r;}); const value=await originalRestore(...args); restoredDone=true; return value; };
    await js(() => [...document.querySelectorAll('[data-testid="chapter-history-panel"] button')].find(b => b.textContent === '恢复此版本').click()); await wait(()=>restoreEntered,'restore not delayed');
    await js(()=>{const view=window.__manaChapterEditorView;view.focus();view.dispatch({selection:{anchor:0,head:view.state.doc.length}});});
    await win.webContents.insertText('恢复期间的新输入');
    assert.equal(await js(()=>window.__manaChapterEditorView.state.doc.toString()),'恢复期间的新输入'); restoreRelease();
    await wait(()=>restoredDone,'restore did not finish'); data.restoreChapterRevision=originalRestore;
    await sleep(150); assert.equal(await js(()=>window.__manaChapterEditorView.state.doc.toString()),'恢复期间的新输入');
    await wait(async()=>await data.readChapter(a.dir,'chapter-001.md')==='恢复期间的新输入','new typing did not autosave against restored baseline');
    await shot('history-restore-preserves-new-input'); pass('history_restore_preserves_new_native_input_and_following_autosave');
    // Authenticated loopback HTTP clients traverse the real LAN-to-IPC path.
    const remote = require('../src/main/lan/remoteServer');
    const status = await remote.start({ host: '127.0.0.1', port: 0 });
    try {
      const origin = `http://127.0.0.1:${status.port}`;
      const auth = await fetch(origin + '/api/lan/auth', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code:status.accessCode}), redirect:'manual' });
      const cookie = auth.headers.get('set-cookie').split(';')[0];
      const rpc = async payload => (await fetch(origin + '/api/rpc', { method:'POST', headers:{Cookie:cookie,'Content-Type':'application/json'}, body:JSON.stringify({channel:'mana:novel:commitManualDraft',payload}) })).json();
      const baseline = await data.listAssets(a.dir);
      const request = {id:a.id,draft:{novelId:a.id,dataType:'assets',baseline,value:baseline.map(item=>({...item,name:'LAN改动'})),draftId:'lan-client',revision:1}};
      const results = await Promise.all([rpc(request),rpc({...request,draft:{...request.draft,draftId:'lan-client-2'}})]);
      assert.equal(results.filter(r=>r.ok).length,1); assert.equal((await data.listAssets(a.dir))[0].name,'LAN改动');
      assert.equal((await rpc({...request,id:b.id})).ok,false); pass('lan_http_clients_share_atomic_version_and_project_checks');
    } finally { await remote.stop(); }
    await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify({ checks, muted: win.webContents.isAudioMuted(), passed: true }, null, 2));
    console.log(`TEST_SUMMARY ${checks}/${checks} passed, 0 failed`); console.log('TEST_DONE'); return { failed: 0 };
  } catch (error) { await shot('failure-' + process.env.MANA_TEST_DIAGNOSTIC_ID); throw error; }
  finally { drafts.commitManualDraft = originalCommit; }
}
module.exports = { runManualDraftsUi };
