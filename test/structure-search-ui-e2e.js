'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function runStructureSearchUi(win) {
  win.webContents.on('console-message', event => { if (event.level >= 2 || ['warning', 'error'].includes(event.level)) console.log('RENDERER', event.message); });
  const novels = require('../src/main/store/novels'), data = require('../src/main/store/novelData');
  const search = require('../src/main/search/searchEngine');
  const originalSearch = search.searchNovel, originalDelete = data.deleteStructure, originalList = data.listChapterMetas;
  const root = process.env.MANA_USER_DATA_ROOT;
  const out = path.resolve('artifacts/data-import-safety-audit/structure-search-2026-10-20/ui'); await fs.mkdir(out, { recursive: true });
  const js = async (fn, ...args) => { const result = await win.webContents.executeJavaScript(`(async () => { try { return {value: await (${fn.toString()})(...${JSON.stringify(args)})}; } catch(e) { return {error: e.stack}; } })()`); if(result.error) throw new Error(result.error); return result.value; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async (fn, label) => { const end = Date.now() + 18000; while (Date.now() < end) { if (await fn()) return; await sleep(80); } throw new Error(label); };
  const click = selector => wait(() => js(s => {
    const button = document.querySelector(s);
    if (!button || button.disabled || button.closest('[inert]')) return false;
    button.click();
    return true;
  }, selector), 'control unavailable: ' + selector);
  const text = () => js(() => document.body.innerText);
  const shot = async name => { await sleep(250); for(let attempt = 0; attempt < 3; attempt++) { try { await fs.writeFile(path.join(out, name + '.png'), (await win.capturePage()).toPNG()); return; } catch(error) { if(attempt === 2) throw error; console.log('SCREENSHOT_RETRY', name, error.message); await sleep(300); } } };
  const type = value => js(value => { const el = document.querySelector('#search-input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  let checks = 0; const pass = name => { checks++; console.log('TEST_PASS structure_search_ui ' + name); };
  const pending = new Map();
  search.searchNovel = async (dir, query, options) => {
    if (query.startsWith('hold-')) return new Promise((resolve, reject) => pending.set(query, { resolve, reject, dir, options }));
    if (query === 'transport-error') throw new Error('测试存储连接失败');
    if (query === 'partial-test') return { status: 'partial', results: [], failures: [{ scope: 'chapterContent', resource: 'chapter-unreadable.md', code: 'EACCES', message: '没有读取权限' }] };
    return originalSearch(dir, query, options);
  };
  const response = (title, owner) => ({ status: 'complete', failures: [], results: [{ type: 'chapter_content', title, snippet: '迟到响应', target: { type: 'chapter', chapterFileName: 'chapter-001.md' } }] });
  try {
    assert.equal(win.webContents.isAudioMuted(), true);
    const a = await novels.createNovel({ title: '卷节搜索甲', dir: path.join(root, 'qa-a') });
    const b = await novels.createNovel({ title: '卷节搜索乙', dir: path.join(root, 'qa-b') });
    const structure = { version: 2, volumes: [
      { id: 'v1', name: '待删除卷', sections: [{ id: 's1', name: '待删除节', chapterFiles: ['chapter-001.md'] }] },
      { id: 'v2', name: '保留卷', sections: [{ id: 's2', name: '保留节', chapterFiles: ['chapter-002.md'] }] },
      { id: 'v3', name: '空卷', sections: [] },
    ] };
    await data.writeChapterWithMeta(a.dir, 'chapter-001.md', '甲项目旧章命中', { title: '甲项目章', volume: 1, section: 1 });
    await data.writeChapterWithMeta(a.dir, 'chapter-002.md', '保留正文', { title: '保留章', volume: 2, section: 1 });
    await novels.saveNovelMeta(a.id, { structure });
    await data.writeChapterWithMeta(b.dir, 'chapter-001.md', '乙项目新章命中', { title: '乙项目章' });
    for (let i = 0; i < 20; i++) await data.writeCharacter(a.dir, { id: `c${i.toString().padStart(2, '0')}`, name: i === 19 ? '精确定位角色' : `普通角色${i}`, background: '卡片正文'.repeat(20) });
    await data.writeWorld(a.dir, { lore: '世界命中专用内容', places: [] });
    await data.writeWorld(b.dir, { lore: '乙项目侧栏世界观', places: [] });
    await data.appendTimelineEvent(a.dir, { id: 'event', description: '事件命中专用内容' });
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await wait(() => js(() => !!document.querySelector('[data-testid="workspace-switcher-trigger"]')), 'workspace missing');
    async function switchTo(id) {
      if (!await js(() => !!document.querySelector('[data-testid="switch-novel"]'))) await click('[data-testid="workspace-switcher-trigger"]');
      await wait(() => js(id => !!document.querySelector(`[data-novel-id="${id}"] [data-testid="switch-novel"]`), id), 'novel missing');
      await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`);
      await wait(async () => (await require('../src/main/store/appConfig').load()).lastNovelId === id, 'switch failed'); await sleep(400);
    }
    async function searchUi(query) { if (!await js(() => !!document.querySelector('#search-input'))) await click('[title="搜索"]'); await wait(() => js(() => !!document.querySelector('#search-input')), 'search input missing'); await type(query); }
    async function resultClick(title) { await wait(() => js(t => [...document.querySelectorAll('button')].some(el => el.innerText.includes(t)), title), 'result missing: ' + title); await js(t => [...document.querySelectorAll('button')].find(el => el.innerText.includes(t)).click(), title); }
    await switchTo(a.id);
    const readWorld = data.readWorld;
    let releaseWorld, waitingForWorld = false;
    const holdWorld = new Promise(resolve => { releaseWorld = resolve; });
    const worldToggle = 'button:has(+ button[title="在编辑器中打开世界观"])';
    try {
      data.readWorld = async dir => {
        const world = await readWorld(dir);
        if (dir === a.dir) { waitingForWorld = true; await holdWorld; }
        return world;
      };
      await click('[title="搜索"]');
      await wait(() => js(() => !!document.querySelector('#search-input')), 'search input missing');
      await click('[title="资源管理器"]');
      await click(worldToggle);
      await wait(() => waitingForWorld, 'project A sidebar did not request its world');
      await switchTo(b.id);
      releaseWorld();
      // Deliver the old IPC reply before checking the visible project.
      await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal((await text()).includes('世界命中专用内容'), false, 'project A sidebar appeared under project B');
      await click(worldToggle);
      await wait(async () => (await text()).includes('乙项目侧栏世界观'), 'project B sidebar did not load its own world');
      await shot('project-scoped-sidebar');
      pass('project_change_ignores_late_sidebar_data');
    } finally {
      releaseWorld();
      data.readWorld = readWorld;
    }
    await switchTo(a.id);
    await searchUi('甲项目旧章命中'); await resultClick('chapter-001.md');
    await wait(() => js(() => window.__manaChapterEditorView?.state.doc.toString() === '甲项目旧章命中'), 'chapter navigation missing'); pass('real_search_opens_bound_chapter');
    await searchUi('精确定位角色'); await resultClick('精确定位角色');
    await wait(() => js(() => document.activeElement?.dataset.resourceId === 'c19'), 'character identity focus missing');
    assert.equal(await js(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), true);
    await shot('character-result-focused'); pass('real_character_result_opens_and_scrolls_to_exact_card');
    await searchUi('世界命中专用内容'); await resultClick('世界观设定'); await wait(async () => (await text()).includes('世界命中专用内容'), 'world navigation missing'); await shot('world-result-open'); pass('world_navigation');
    await searchUi('事件命中专用内容'); await resultClick('事件命中专用内容'); await wait(() => js(() => !!document.querySelector('[data-testid="data-tab-edit"]')), 'timeline missing'); await shot('timeline-result-open'); pass('timeline_navigation');
    await searchUi('transport-error'); await wait(async () => (await text()).includes('测试存储连接失败'), 'failure absent');
    assert.equal((await text()).includes('未找到匹配结果'), false); await shot('search-error'); pass('ipc_failure_is_not_no_results');
    await type('partial-test'); await wait(async () => (await text()).includes('chapter-unreadable.md'), 'partial absent'); await shot('search-partial'); pass('partial_scope_visible');
    await type('不存在的内容'); await wait(async () => (await text()).includes('未找到匹配结果'), 'empty state absent'); pass('successful_no_match');
    await type('hold-old'); await wait(() => pending.has('hold-old'), 'old request missing');
    await type('乙项目'); await wait(async () => (await text()).includes('未找到匹配结果'), 'new no match missing');
    pending.get('hold-old').resolve(response('旧请求不得显示')); await sleep(350); assert.equal((await text()).includes('旧请求不得显示'), false); pass('out_of_order_query_cannot_publish');
    await type('hold-clear'); await wait(() => pending.has('hold-clear'), 'clear request missing'); await type(''); pending.get('hold-clear').resolve(response('清空后不得显示')); await sleep(350); assert.equal((await text()).includes('清空后不得显示'), false); pass('clear_invalidates_pending');
    await type('hold-error'); await wait(() => pending.has('hold-error'), 'error request missing'); await type('不存在的内容'); await sleep(450); pending.get('hold-error').reject(new Error('迟到错误不得显示')); await sleep(250); assert.equal((await text()).includes('迟到错误不得显示'), false); pass('late_error_cannot_replace_current');
    await type('hold-category'); await wait(() => pending.has('hold-category'), 'category request missing');
    const firstCategoryRequest = pending.get('hold-category');
    await js(() => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '角色').click());
    await wait(() => pending.get('hold-category') !== firstCategoryRequest, 'new category request absent');
    firstCategoryRequest.resolve(response('旧类别不得显示')); await sleep(100); assert.equal((await text()).includes('旧类别不得显示'), false);
    pending.get('hold-category').resolve({ status: 'complete', results: [], failures: [] }); await sleep(200); pass('category_change_invalidates_old_request');
    await js(() => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '全部').click());
    await type('hold-unmount'); await wait(() => pending.has('hold-unmount'), 'unmount request missing');
    await click('[title="资源管理器"]'); pending.get('hold-unmount').resolve(response('卸载后不得显示')); await searchUi('不存在的内容'); await sleep(450); assert.equal((await text()).includes('卸载后不得显示'), false); pass('unmount_invalidates_pending_request');
    await type('hold-project'); await wait(() => pending.has('hold-project'), 'project request missing'); const oldProjectRequest = pending.get('hold-project');
    await switchTo(b.id); await searchUi('乙项目新章命中'); await resultClick('chapter-001.md').catch(async () => { await js(() => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '全部').click()); await resultClick('chapter-001.md'); });
    oldProjectRequest.resolve(response('甲旧项目不得显示')); await sleep(300); assert.equal((await text()).includes('甲旧项目不得显示'), false);
    await wait(() => js(() => window.__manaChapterEditorView?.state.doc.toString() === '乙项目新章命中'), 'wrong project chapter'); pass('project_switch_invalidates_and_navigates_same_filename_in_correct_project');
    await switchTo(a.id); await click('[title="资源管理器"]');
    await js(() => { window.confirm = () => false; });
    await click('[data-volume-id="v1"] button[title="删除卷"]'); await sleep(150); assert.equal(await data.readChapter(a.dir, 'chapter-001.md'), '甲项目旧章命中'); pass('volume_cancel_preserves_files');
    await js(() => { window.confirm = () => true; });
    data.deleteStructure = async () => { throw new Error('注入删除存储失败'); };
    await click('[data-volume-id="v1"] button[title="删除卷"]'); await wait(async () => (await text()).includes('注入删除存储失败'), 'delete error absent');
    assert.equal(await js(() => !!document.querySelector('[data-volume-id="v1"]')), true); assert.equal(await data.readChapter(a.dir, 'chapter-001.md'), '甲项目旧章命中'); await shot('delete-failure-retains-tree'); pass('delete_failure_preserves_tree_and_files');
    data.deleteStructure = async () => { throw Object.assign(new Error('rollback blocked'), { code: 'recovery_required', recoveryError: '外部版本冲突' }); };
    await click('[data-volume-id="v1"] button[title="删除卷"]'); await wait(async () => (await text()).includes('自动恢复遇到外部修改'), 'recovery failure absent');
    assert.equal(await js(() => !!document.querySelector('[data-volume-id="v1"]')), true); await shot('recovery-conflict-notice'); pass('incomplete_recovery_is_explicit');
    data.deleteStructure = async (...args) => {
      const receipt = await originalDelete(...args);
      data.listChapterMetas = async () => { throw new Error('注入名称刷新失败'); };
      return receipt;
    };
    await click('[data-volume-id="v1"] button[title="删除卷"]'); await wait(() => js(() => !document.querySelector('[data-volume-id="v1"]')), 'volume still visible');
    await wait(async () => (await text()).includes('删除已完成，显示名称刷新失败'), 'post-commit warning absent');
    assert.ok((await text()).includes('注入名称刷新失败'));
    await shot('volume-deleted-refresh-warning');
    data.deleteStructure = originalDelete;
    data.listChapterMetas = originalList;
    await click('[title="从磁盘刷新章节列表"]');
    await wait(() => js(() => document.querySelector('[data-chapter-file="chapter-002.md"]')?.textContent.includes('第1章')), 'remaining chapter was not reindexed after retry');
    await wait(async () => !(await text()).includes('删除已完成，显示名称刷新失败'), 'stale delete warning after successful refresh');
    pass('post_commit_refresh_failure_does_not_claim_delete_failed');
    await assert.rejects(fs.access(path.join(a.dir, 'chapters/chapter-001.md'))); assert.equal(await data.readChapter(a.dir, 'chapter-002.md'), '保留正文'); await shot('volume-deleted'); pass('volume_delete_commits_files_and_ui');
    await click('[data-volume-id="v3"] button[title="删除卷"]'); await wait(() => js(() => !document.querySelector('[data-volume-id="v3"]')), 'empty volume remains'); pass('empty_volume_delete');
    await click('[data-section-id="s2"] button[title="删除节"]'); await wait(() => js(() => !document.querySelector('[data-section-id="s2"]')), 'section remains'); await assert.rejects(fs.access(path.join(a.dir, 'chapters/chapter-002.md'))); pass('section_delete_commits_files_and_ui');
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); }); await wait(() => js(() => !!document.querySelector('[data-volume-id="v2"]')), 'retained volume absent after reopen');
    assert.equal(await js(() => !!document.querySelector('[data-chapter-file]')), false); assert.equal((await data.listChapters(a.dir)).length, 0); await shot('reopened-without-resurrection'); pass('reload_keeps_empty_volume_and_no_resurrected_chapters');
    await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify({ checks, passed: true, muted: win.webContents.isAudioMuted(), at: new Date().toISOString() }, null, 2));
    console.log(`TEST_SUMMARY ${checks}/${checks} passed, 0 failed`); console.log('TEST_DONE'); return { failed: 0 };
  } catch (e) { await fs.writeFile(path.join(out, 'failure.txt'), e.stack || String(e)); await shot('failure').catch(error => console.error('SCREENSHOT_FAILED', error.message)); throw e; }
  finally { search.searchNovel = originalSearch; data.deleteStructure = originalDelete; data.listChapterMetas = originalList; }
}
module.exports = { runStructureSearchUi };
