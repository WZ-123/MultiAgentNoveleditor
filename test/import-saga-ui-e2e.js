'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// Exercise the production extraction/verification callbacks while replacing only
// model transport. This is deterministic UI evidence, not semantic model QA.
async function nativeAnalysisReply(request, data, extra = {}) {
  const source = request.sourceDocuments.find((doc) => doc.name === 'source.txt').text;
  const quote = source.trim().slice(0, 8);
  const cited = (item) => ({ ...item, evidence: Object.fromEntries(Object.keys(item).filter((key) => key !== 'evidence').map((key) => [key, { quote }])) });
  const value = typeof data === 'string' ? data : Array.isArray(data) ? data.map(cited) : cited(data);
  const reply = { data: value, authorConstraints: [], evidence: { quote }, verification: { status: 'supported', sourceChecked: true }, ...extra };
  const styleProtocol = require('../src/main/import/styleAnalysis').STYLE_PROTOCOL;
  if (request.text.includes(styleProtocol.observationFormat)) {
    const line = source.split('\n').findIndex(text => text.trim() && !text.startsWith('【')) + 1;
    reply.observations = [{ text: '核对动作反复出现。', evidence: { ranges: [[line, line]] } }];
    delete reply.data;
  } else if (request.sourceDocuments.some(doc => doc.name === 'observations.txt')) {
    const observations = JSON.parse(request.sourceDocuments.find(doc => doc.name === 'observations.txt').text);
    reply.evidence = observations[0].observations[0].evidence;
    reply.claims = require('./fixtures/style-profile.cjs').claims(source);
  }
  const text = JSON.stringify(reply);
  const followup = await request.inspectResult({ text, threadId: 'ui-native-fixture', turnId: 'fixture', items: [{ type: 'commandExecution', status: 'completed' }] });
  if (followup) throw new Error('native fixture rejected: ' + followup);
  return { text };
}

async function runImportSagaUiRegressionTest(mainWindow) {
  const root = path.resolve(__dirname, '..');
  const fixtureRoot = path.join(process.env.MANA_USER_DATA_ROOT, 'import-ui-fixture');
  let sourceFile = path.join(fixtureRoot, 'p0-import-ui.html');
  const targetParent = path.join(fixtureRoot, 'projects');
  const targetDir = path.join(targetParent, 'p0-import-ui');
  const artifactDir = process.env.MANA_IMPORT_UI_ARTIFACT_DIR ? path.resolve(process.env.MANA_IMPORT_UI_ARTIFACT_DIR) : path.join(root, 'artifacts', 'data-import-safety-audit', 'ui');
  const results = { total: 0, passed: 0, failed: 0 };
  const rendererMessages = [];
  mainWindow.webContents.on('console-message', (...args) => { const details = args.find((a) => a && typeof a === 'object' && typeof a.message === 'string'); rendererMessages.push(details ? { level: details.level, message: details.message } : args.filter((a) => typeof a === 'string')); });
  const pass = (name, detail = '') => { results.total += 1; results.passed += 1; console.log(`TEST_PASS ${name}${detail ? `: ${detail}` : ''}`); };
  const fail = (name, error) => { results.total += 1; results.failed += 1; console.log(`TEST_FAIL ${name}: ${error?.message || error}`); };
  const readWorkspace = () => mainWindow.webContents.executeJavaScript(`({
    chapters: [...document.querySelectorAll('[data-chapter-file]')].map(row => row.dataset.chapterFile),
    legacyChapters: localStorage.getItem('mana-chapters-v1')
  })`);

  await fs.mkdir(targetParent, { recursive: true });
  await fs.mkdir(artifactDir, { recursive: true });
  const sourceProse = '开场正文必须保留。\n## 插曲甲\n她推开门，确认走廊无人。\n## 插曲乙\n他写下,}\n```text\n时间：故事里的代码。\n```';
  const messages = [['USER', '采用旧稿。'], ['ASSISTANT', sourceProse], ['USER', '改用新稿。'], ['ASSISTANT', '新稿正文。'], ['USER', '撤回新稿，恢复旧稿。']];
  await fs.writeFile(sourceFile, '<html><title>p0-import-ui</title><body>' + messages.map(([role, text]) => '<div class="mb-4"><b>' + role + ':</b><div class="break-words">' + text.replaceAll('\n', '<br>') + '</div></div>').join('') + '</body></html>', 'utf8');

  const { dialog } = require('electron');
  const originalDialog = dialog.showOpenDialog;
  dialog.showOpenDialog = async (...args) => {
    const options = args.find((item) => item && typeof item === 'object' && Array.isArray(item.properties)) || {};
    return options.properties?.includes('openDirectory')
      ? { canceled: false, filePaths: [targetParent] }
      : { canceled: false, filePaths: [sourceFile] };
  };

  const analyzer = require(path.join(root, 'src/main/import/analysisJobs'));
  const originalStart = analyzer.startAnalyses;
  const originalFinalize = analyzer.finalizeAnalyses;
  const nativeService = require(path.join(root, 'src/main/codex-runtime')).getCodexSessionService();
  const originalOneShot = nativeService.runOneShot;
  nativeService.runOneShot = async () => ({ text: JSON.stringify({
    candidates: [{id:'old',title:'保留旧稿',spans:[{messageId:'m2',fromLine:1,toLine:8}]},{id:'new',title:'新稿',spans:[{messageId:'m4',fromLine:1,toLine:1}]}],
    decisions: [
      {action:'select',candidateId:'old',replaces:[],evidence:[{messageId:'m1',quote:'采用旧稿。'}]},
      {action:'select',candidateId:'new',replaces:['old'],evidence:[{messageId:'m3',quote:'改用新稿。'}]},
      {action:'restore',candidateId:'old',replaces:['new'],evidence:[{messageId:'m5',quote:'撤回新稿，恢复旧稿。'}]},
    ], unresolved: [],
  }) });
  const initialExtraction = nativeService.runOneShot;
  const enrichmentService = require(path.join(root, 'src/main/import/characterEnricher'));
  const originalEnrich = enrichmentService.enrichCharacters;
  let analysisMode = 'complete', analysisDir = '';
  analyzer.startAnalyses = async (_stagingDir, { abortSignal, onProgress } = {}) => {
    onProgress?.({ taskId: 'world', status: 'running', sourceText: 'PRIVATE-ANALYSIS-FIXTURE' });
    analysisDir = _stagingDir;
    if (abortSignal?.aborted) throw abortSignal.reason;
    return { runIds: ['import-ui-world'], taskIds: ['world'], chunkMode: false, chunkCount: 1 };
  };
  analyzer.finalizeAnalyses = async () => {
    await delay(900);
    if (analysisMode === 'partial') return { status: 'partial', characters: 0, domains: [{ taskId: 'world', status: 'failed', errors: [{ error: 'fixture world failed' }] }], chunkCount: 1 };
    if (analysisMode === 'merge') {
      await fs.writeFile(path.join(analysisDir, 'characters', 'ui-new.json'), JSON.stringify({ id: 'ui-new', name: '界面新增角色', personality: '谨慎' }));
      await fs.writeFile(path.join(analysisDir, 'world', 'places.json'), JSON.stringify({ places: [{ name: '界面地点', description: '导入描述' }] }));
      await fs.writeFile(path.join(analysisDir, 'world', 'lore.md'), '界面导入世界');
    }
    return { status: 'complete', characters: analysisMode === 'merge' ? 1 : 0, factions: 0, timeline: 0, lore: 12, outline: 24, style: 12, chunkMode: false, chunkCount: 1 };
  };

  try {
    mainWindow.setSize(1440, 920);
    assert.equal(mainWindow.isVisible(), false, 'QA must stay hidden');
    assert.equal(mainWindow.webContents.isAudioMuted(), true, 'QA must stay muted');
    await delay(600);
    await mainWindow.webContents.executeJavaScript("localStorage.setItem('mana-chapters-v1', JSON.stringify([{content: '等待作者认领的旧稿'}]))");
    const initialWorkspace = await readWorkspace();
    const ui = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        async function waitFor(predicate, message, timeout = 20000) {
          const started = Date.now();
          while (Date.now() - started < timeout) {
            const value = predicate();
            if (value) return value;
            await sleep(100);
          }
          throw new Error(message);
        }
        function button(text) {
          return Array.from(document.querySelectorAll('button')).find((item) => (item.textContent || '').includes(text) && item.getBoundingClientRect().width > 0);
        }
        async function click(text) {
          const target = await waitFor(() => button(text), 'button not found: ' + text);
          target.click();
          await sleep(100);
        }
        await click('小说');
        await click('导入外部小说文件');
        await click('点击选择文件');
        await waitFor(() => button('解析文件') && !button('解析文件').disabled, 'parse button unavailable');
        await click('解析文件');
        await waitFor(() => document.body.innerText.includes('解析完成：共'), 'parse result missing');
        const preview = document.querySelector('[data-testid="import-source-preview"]');
        const selectedProse=preview?.querySelector('details pre')?.textContent || '';
        if (!selectedProse.includes('开场正文必须保留。') || !selectedProse.includes('他写下,}') || selectedProse.includes('新稿正文。')) throw new Error('source preview lost original or selected withdrawn draft');
        preview.querySelector('details').open = true;

        await click('下一步');
        if (document.querySelector('input[name="hasFanwork"]')) throw new Error('import must not require work classification');
        await click('选择父目录');
        await waitFor(() => document.body.innerText.includes('项目将创建在'), 'target directory preview missing');
        await click('开始导入并分析');
        await waitFor(() => document.querySelector('[data-testid="import-run-snapshot"][data-import-state="analyzing"]'), 'durable analyzing snapshot missing');
        await waitFor(() => document.querySelector('[data-analysis-task="world"][data-status="running"]'), 'live domain progress missing from the importing window');
        if (document.body.innerText.includes('PRIVATE-ANALYSIS-FIXTURE')) throw new Error('raw analysis details reached the panel');
        return { analyzing: true, text: document.body.innerText.slice(-1200) };
      })()
    `, true);
    if (ui.analyzing) pass('IMPORT_UI1_file_to_durable_analyzing_snapshot');
    assert.deepEqual(await readWorkspace(), initialWorkspace, 'staging must preserve the visible chapter tree and unclaimed legacy manuscript');
    const analyzingShot = path.join(artifactDir, 'import-saga-analyzing.png');
    await fs.writeFile(analyzingShot, (await mainWindow.capturePage(undefined, { stayHidden: true })).toPNG());
    console.log(`TEST_SCREENSHOT ${analyzingShot}`);

    await mainWindow.webContents.executeJavaScript(`(async () => {
      const start = Date.now();
      while (Date.now() - start < 20000) {
        const create = [...document.querySelectorAll('button')].find((b) => b.textContent === '审阅后创建项目');
        if (document.querySelector('[data-import-state="review"]') && create && !create.disabled) {
          if (document.body.innerText.includes('角色归属标记') || document.body.innerText.includes('开始联网补全角色信息')) throw new Error('import exposes staging web research');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('complete analysis must wait for explicit creation');
    })()`);
    assert.equal(await fs.access(targetDir).then(() => true, () => false), false, 'analysis alone must not create a formal project');
    const summaryShot = path.join(artifactDir, 'import-complete-analysis-review.png');
    await fs.writeFile(summaryShot, (await mainWindow.capturePage(undefined, { stayHidden: true })).toPNG());
    console.log('TEST_SCREENSHOT ' + summaryShot);
    pass('IMPORT_UI_complete_analysis_waits_for_explicit_create_without_staging_web_research');

    const completed = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const started = Date.now();
        while (Date.now() - started < 30000) {
          const snapshot = document.querySelector('[data-testid="import-run-snapshot"]');
          if (snapshot?.dataset.importState === 'review') {
            const create = [...document.querySelectorAll('button')].find((b) => b.textContent === '审阅后创建项目');
            if (create && !create.disabled) create.click();
          }
          if (snapshot?.dataset.importState === 'completed' && document.body.innerText.includes('导入成功')) {
            return { state: snapshot.dataset.importState, text: document.body.innerText.slice(-1200) };
          }
          await sleep(120);
        }
        throw new Error('completed ImportRun UI state missing');
      })()
    `, true);
    if (completed.state === 'completed') pass('IMPORT_UI2_review_promote_and_open_reaches_completed');
    await delay(800);
    await mainWindow.webContents.executeJavaScript(`(async () => {
      const started = Date.now();
      while (Date.now() - started < 15000) {
        if (!document.body.innerText.includes('正在载入工作区') && document.body.innerText.includes('p0-import-ui')) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('promoted workspace did not finish loading');
    })()`);
    const completedShot = path.join(artifactDir, 'import-saga-completed.png');
    await fs.writeFile(completedShot, (await mainWindow.capturePage(undefined, { stayHidden: true })).toPNG());
    console.log(`TEST_SCREENSHOT ${completedShot}`);

    const chapter = await fs.readFile(path.join(targetDir, 'chapters', 'chapter-001.md'), 'utf8');
    if (!chapter.includes(sourceProse)) throw new Error('original prose, headings or code changed in formal import');
    const sourceMeta=JSON.parse(await fs.readFile(path.join(targetDir,'novel.json'),'utf8')).importMeta;
    if(sourceMeta?.selectionAudits?.[0]?.selected?.[0]!=='old')throw new Error('global source decision audit missing in formal project');
    pass('IMPORT_UI_DESIGN3_chatbox_preview_restore_and_official_source_audit_readback');

    const manifest = JSON.parse(await fs.readFile(path.join(targetDir, '.mana', 'import-manifest.json'), 'utf8'));
    const novels = require(path.join(root, 'src/main/store/novels'));
    const registered = (await novels.listNovels()).find((item) => path.resolve(item.dir) === path.resolve(targetDir));
    if (chapter.includes('她推开门') && manifest.resources?.length > 0 && registered) pass('IMPORT_UI3_disk_manifest_and_registry_readback');
    else fail('IMPORT_UI3_disk_manifest_and_registry_readback', 'chapter, manifest, or registry receipt is missing');

    async function flow(code) {
      return mainWindow.webContents.executeJavaScript(`(async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const visible = (item) => item.getBoundingClientRect().width > 0;
        const button = (text) => text === '小说' ? document.querySelector('[data-testid="workspace-switcher-trigger"]') : [...document.querySelectorAll('button')].find((item) => visible(item) && item.textContent.includes(text));
        const wait = async (predicate, message) => { const start = Date.now(); while (Date.now() - start < 15000) { const found = predicate(); if (found) return found; await sleep(80); } throw new Error(message); };
        const click = async (text) => { const target = await wait(() => button(text) && !button(text).disabled && button(text), 'button unavailable: ' + text); target.click(); await sleep(150); };
        const switchNovel = async (id, title) => {
          await click('小说');
          const row = await wait(() => { const item = document.querySelector('[data-novel-id=' + JSON.stringify(id) + ']'); return item && visible(item) && item; }, 'project row unavailable: ' + title);
          const target = await wait(() => { const item = row.querySelector('[data-testid="switch-novel"]'); return item && visible(item) && !item.disabled && item; }, 'switch button unavailable: ' + title);
          target.click();
          await wait(() => !visible(row) && document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes(title), 'formal project switch did not finish: ' + title);
          await sleep(150);
        };
        const closeImport = async () => { const title = [...document.querySelectorAll('span')].find((item) => visible(item) && item.textContent === '导入外部小说'); title?.parentElement.parentElement.querySelector('button')?.click(); await wait(() => ![...document.querySelectorAll('span')].some((item) => visible(item) && item.textContent === '导入外部小说'), 'import panel did not close'); };
        ${code}
      })()`, true);
    }
    async function screenshot(name) {
      await delay(250);
      const file = path.join(artifactDir, name + '.png');
      try { await fs.writeFile(file, (await mainWindow.capturePage(undefined, { stayHidden: true })).toPNG()); }
      catch (error) { throw new Error(`capturePage failed at ${name}: ${error.message}`, { cause: error }); }
      console.log('TEST_SCREENSHOT ' + file);
    }
    sourceFile=path.join(fixtureRoot,'p0-import-ui.html');nativeService.runOneShot=initialExtraction;
    await flow(`if(button('完成'))await click('完成'); await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件'); await wait(() => document.querySelector('[data-testid="import-source-preview"]'), 'Chatbox preview missing'); document.querySelector('[data-testid="import-source-preview"] details').open=true;`);
    await screenshot('design-chatbox-original-preview');
    await flow(`const preview=document.querySelector('[data-testid="import-source-preview"]'); preview.querySelectorAll(':scope > details')[1].open=true; preview.scrollTop=preview.scrollHeight;`);
    await screenshot('design-chatbox-decisions-preview');
    await flow(`await closeImport();`);
    pass('IMPORT_UI_DESIGN4_expanded_original_preview_is_available_before_any_staging_write');
    await flow(`
      if (button('完成')) await click('完成');
      window.dispatchEvent(new Event('offline'));
      await window.mana.networkStatus.set('offline');
      await window.mana.novel.saveChapter(${JSON.stringify(registered.id)}, 'chapter-001.md', '离线正文'.repeat(500));
      await window.mana.novel.writeStyleMemory(${JSON.stringify(registered.id)}, '离线文风'.repeat(500));
      window.dispatchEvent(new Event('online'));
      await wait(() => button('确认保存记录'), 'offline dialog missing');
    `);
    await screenshot('offline-saved-records');
    await flow(`await click('确认保存记录'); await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'offline confirmation did not close');`);
    const data = require(path.join(root, 'src/main/store/novelData'));
    if ((await data.readChapter(targetDir, 'chapter-001.md')).length !== 2000 || (await data.readStyleMemory(targetDir)).length !== 2000) throw new Error('offline UI truncated saved content');
    pass('IMPORT_UI4_offline_confirmation_preserves_2000_char_body_and_style');

    analysisMode = 'partial'; sourceFile = path.join(fixtureRoot, 'partial-book.txt');
    await fs.writeFile(sourceFile, '第1章 部分分析\n\n只完成部分分析，不能自动提升。\n');
    await flow(`
      await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件');
      await wait(() => document.body.innerText.includes('解析完成：共'), 'partial parse missing'); await click('下一步'); await click('选择父目录'); await click('开始导入并分析');
      await wait(() => document.querySelector('[data-testid="import-partial-analysis"]'), 'partial status missing');
      if (document.querySelector('[data-import-state="completed"]')) throw new Error('partial analysis was silently promoted');
    `);
    await screenshot('partial-analysis-review');
    if (await fs.access(path.join(targetParent, 'partial-book')).then(() => true, () => false)) throw new Error('partial project was auto-promoted');
    pass('IMPORT_UI5_partial_analysis_is_visible_and_requires_review');
    await flow(`await closeImport(); await sleep(200);`);

    await data.writeCharacter(targetDir, { id: 'ui-same-name-old', name: '界面新增角色', personality: '现有同名渔夫', memory: '保留原身份' });
    analysisMode = 'merge'; sourceFile = path.join(fixtureRoot, 'merge-book.txt');
    await fs.writeFile(sourceFile, '第1章 合并正文\n\n界面新增角色抵达界面地点。\n');
    const workspaceBeforeMerge = await readWorkspace();
    await data.writeWorld(targetDir, { lore: '界面旧世界', places: [{ name: '界面地点', description: '现有描述' }] });
    await flow(`
      await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件');
      await wait(() => document.body.innerText.includes('解析完成：共'), 'merge parse missing');
      document.querySelector('input[name="targetMode"][value="existing"]').click(); await sleep(150);
      const select = [...document.querySelectorAll('select')].find((item) => visible(item) && [...item.options].some((option) => option.value === ${JSON.stringify(registered.id)}));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(registered.id)});
      select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(150); await click('下一步'); await click('确认导入并自动分析');
      await wait(() => button('继续（冲突检测）') || button('继续'), 'analysis continuation missing');
      const next = button('继续（冲突检测）') || button('继续'); next.click(); await sleep(200);
      await wait(() => button('接受并进入合并模式') || button('无冲突，直接导入'), 'conflict report missing');
      (button('接受并进入合并模式') || button('无冲突，直接导入')).click();
      await wait(() => document.body.innerText.includes('合并模式') && button('接受导入版'), 'merge review missing');
      if (!document.body.innerText.includes('界面新增角色')) throw new Error('new character absent from review');
    `);
    await flow(`if (!document.querySelector('select[aria-label=\"角色身份匹配\"]')) throw new Error('identity review control missing');`);
    await screenshot('merge-complete-plan');
    assert.deepEqual(await readWorkspace(), workspaceBeforeMerge, 'pending merge must retain the active project tree and unclaimed manuscript');
    await flow(`const select = document.querySelector('select[aria-label="角色身份匹配"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'ui-same-name-old'); select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(200);`);
    await screenshot('merge-explicit-identity-target');
    await flow(`await click('接受导入版'); const select = document.querySelector('select[aria-label="角色身份匹配"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ''); select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(200); await click('接受导入版');`);
    const projects = await require(path.join(root, 'src/main/import/stagingProject')).listStagingProjects();
    const imported = projects.find((project) => project.sourceFiles.includes(sourceFile));
    const run = await new (require(path.join(root, 'src/main/import/importRunStore')).ImportRunStore)().findByImportId(imported.id);
    const engine = require(path.join(root, 'src/main/import/mergeSessions'));
    const session = await engine.getMergeSession(run.mergeSessionId);
    const mergeFlow = code => flow(`
      const row = label => [...document.querySelectorAll('button')].find(b => b.querySelector('span.truncate')?.textContent === label);
      const open = async label => { row(label).click(); await sleep(100); };
      const note = () => document.querySelector('fieldset textarea[placeholder]');
      const editor = () => document.querySelector('fieldset textarea:not([placeholder])');
      const action = async label => {
        const btn = [...document.querySelectorAll('fieldset button')].find(b => b.textContent.trim() === label && visible(b));
        if (!btn || btn.disabled) throw Error('merge action unavailable: ' + label);
        btn.click(); await sleep(80);
      };
      const input = async (el, value) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles:true })); await sleep(60);
      };
      const settled = () => wait(() => button('保存并退出') && !button('保存并退出').disabled, 'merge acknowledgement missing');
      const match = async id => {
        const select = document.querySelector('select[aria-label="角色身份匹配"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, id);
        select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(80);
        if (select.value !== id) throw Error('character target unavailable: ' + id);
      };
      ${code}
    `);
    await mergeFlow(`
      await open('world/lore.md');
      await input(note(), '仅世界观的批注');
      await action('编辑');
      await input(editor(), '世界观未提交草稿');
      await open('world/places.json');
    `);
    await screenshot('merge-navigation-other-file');
    await mergeFlow(`
      if (editor() || note().value !== '') throw Error('world/lore.md editor or note leaked into world/places.json');
      await open('world/lore.md');
      if (editor()?.value !== '世界观未提交草稿' || note().value !== '仅世界观的批注') throw Error('navigation lost the original draft or note');
    `);
    await screenshot('merge-navigation-resumed-draft');
    const decide = engine.applyDecision;
    try {
      engine.applyDecision = async () => { throw Error('测试审阅写入失败'); };
      await mergeFlow(`
        await action('保存');
        await wait(() => document.querySelector('[role="alert"]')?.textContent.includes('测试审阅写入失败'), 'failed edit not reported');
        if (editor()?.value !== '世界观未提交草稿' || note().value !== '仅世界观的批注') throw Error('failed edit lost its draft');
      `);
      await screenshot('merge-edit-failed-retained');
    } finally { engine.applyDecision = decide; }
    await mergeFlow(`
      await click('继续审阅'); await action('保存'); await settled();
      if (editor()) throw Error('acknowledged editor did not close');
    `);
    const reviewed = await engine.getMergeSession(run.mergeSessionId);
    const edited = reviewed.items.find(item => item.label === 'world/lore.md');
    assert.equal(edited.resolvedContent, '世界观未提交草稿');
    assert.equal(edited.userNote, '仅世界观的批注');
    assert.equal(reviewed.items.find(item => item.label === 'world/places.json').resolution, null);
    try {
      engine.applyDecision = async () => { throw Error('测试改选保存失败'); };
      await mergeFlow(`
        await action('接受现有版');
        await wait(() => document.querySelector('[role="alert"]')?.textContent.includes('测试改选保存失败'), 'failed choice not reported');
        if (!button('保存并退出').disabled || row('world/lore.md').textContent.includes('已解决')) throw Error('failed choice exposed an older decision');
      `);
    } finally { engine.applyDecision = decide; }
    await mergeFlow(`
      await click('继续审阅'); await action('接受现有版'); await settled();
      await action('重置'); await settled();
      if (note().value !== '') throw Error('reset retained the note');
      await open('界面新增角色'); await action('接受现有版'); await settled();
      await input(note(), '仅独立身份'); await action('编辑');
      if (editor()?.value !== '') throw Error('empty existing version replaced with imported content');
      if (!button('保存并退出').disabled || row('界面新增角色').textContent.includes('已解决')) throw Error('editing exposed the old choice');
      await input(editor(), '取消后不再使用的草稿');
      await action('取消'); await settled(); await action('编辑');
      if (editor()?.value !== '' || note().value !== '仅独立身份') throw Error('cancel did not discard only the editor text');
      await input(editor(), '仅独立角色的草稿');
      await match('ui-same-name-old');
      if (editor() || note().value) throw Error('draft crossed character identities');
      if (!button('保存并退出').disabled || row('界面新增角色').textContent.includes('已解决')) throw Error('unconfirmed identity exposed a previous decision');
      await input(note(), '仅同名角色'); await action('编辑');
      const card = JSON.parse(editor().value);
      if (card.id !== 'ui-same-name-old' || card.personality !== '谨慎') throw Error('editor is not based on selected identity');
      await match('');
      if (editor()?.value !== '仅独立角色的草稿' || note().value !== '仅独立身份') throw Error('lost independent draft');
      await action('取消'); await settled();
      if (!row('界面新增角色').textContent.includes('已解决')) throw Error('alternate draft blocked the confirmed choice');
      await match('ui-same-name-old');
      if (JSON.parse(editor().value).id !== 'ui-same-name-old' || note().value !== '仅同名角色') throw Error('lost matched draft');
      await action('取消');
    `);
    let aiInput;
    nativeService.runOneShot = async request => {
      aiInput = JSON.parse(request.text.split('\n').at(-1));
      return { text: JSON.stringify({ status:'keep_imported', content:null }) };
    };
    try {
      await mergeFlow(`await action('AI合并'); await settled();`);
      assert.equal(aiInput.userNote, '仅同名角色');
      assert.equal(JSON.parse(aiInput.versions.imported).id, 'ui-same-name-old');
      assert.equal(JSON.parse(aiInput.versions.existing).personality, '现有同名渔夫');
      const matched = (await engine.getMergeSession(run.mergeSessionId)).items.find(item => item.type === 'character');
      assert.equal(matched.identityTarget, 'ui-same-name-old');
      assert.equal(matched.resolvedContent, aiInput.versions.imported);
    } finally { nativeService.runOneShot = originalOneShot; }
    await screenshot('merge-reviewed-identity-sources');
    await mergeFlow(`
      await action('重置'); await settled(); await match('');
      if (editor() || note().value) throw Error('explicit reset left a stale identity draft');
      await action('接受导入版'); await settled();
    `);
    pass('IMPORT_UI_merge_drafts_isolated_by_item_and_target_with_failure_retry_empty_edit_and_AI_input');
    // Production AI-merge IPC and session store, deterministic transport failures.
    const worldItem = session.items.find(item => item.label === 'world/lore.md');
    if (!worldItem) throw new Error('AI merge world item missing');
    const beforeWorld = await data.readWorld(targetDir);
    await flow(`const target = [...document.querySelectorAll('button')].find(button => button.querySelector('span.truncate')?.textContent === 'world/lore.md'); target.click(); await sleep(100);
      const input = [...document.querySelectorAll('textarea')].find(visible); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '保留现有版，不采用导入版'); input.dispatchEvent(new Event('input', { bubbles: true })); await sleep(100);`);
    for (const output of ['', '{"status":"merged","content":""}', '畸形输出']) {
      nativeService.runOneShot = async () => ({ text: output });
      await flow(`await click('AI合并'); await wait(() => document.querySelector('[role="alert"]')?.textContent.includes('冲突仍待解决'), 'AI failure feedback missing');`);
      const pending = (await engine.getMergeSession(run.mergeSessionId)).items.find(item => item.id === worldItem.id);
      if (pending.resolution || pending.status === 'resolved') throw new Error('failed AI fabricated a merge decision');
      if ((await data.readWorld(targetDir)).lore !== beforeWorld.lore) throw new Error('failed AI wrote formal world');
    }
    await screenshot('design-ai-merge-failed-pending');
    pass('IMPORT_UI_DESIGN1_empty_and_malformed_AI_results_leave_conflict_pending');
    let releaseAi;
    nativeService.runOneShot = () => new Promise(resolve => { releaseAi = resolve; });
    await flow(`await click('AI合并'); await wait(() => button('AI合并中...'), 'AI pending state missing'); await click('接受现有版');`);
    while (!releaseAi) await delay(20);
    releaseAi({ text: JSON.stringify({ status: 'merged', content: '迟到结果不应生效' }) });
    await flow(`await wait(() => button('AI合并') && !button('AI合并').disabled, 'AI never settled');`);
    const retained = (await engine.getMergeSession(run.mergeSessionId)).items.find(item => item.id === worldItem.id);
    if (retained.resolution !== 'right') throw new Error('late AI overwrote explicit user selection');
    nativeService.runOneShot = originalOneShot;
    await screenshot('design-ai-merge-retained-existing');
    pass('IMPORT_UI_DESIGN2_late_AI_cannot_override_user_choice');
    // All choices originate in visible controls, including non-conflicting additions.
    for (const item of session.items) {
      await flow(`const target = [...document.querySelectorAll('button')].find((button) => button.querySelector('span.truncate')?.textContent === ${JSON.stringify(item.label)}); if (!target) throw new Error('review item missing'); target.click(); await sleep(100); await click('接受导入版');`);
    }
    const resetTarget = session.items[0], retainedDecision = session.items[1];
    assert.ok(resetTarget && retainedDecision, 'reset regression requires at least two reviewed items');
    assert.equal((await engine.getMergeSummary(run.mergeSessionId)).resolved, session.items.length);
    await flow(`
      const row = (label) => [...document.querySelectorAll('button')].find((button) => button.querySelector('span.truncate')?.textContent === label);
      row(${JSON.stringify(resetTarget.label)}).click(); await sleep(100); await click('重置');
      await wait(() => !row(${JSON.stringify(resetTarget.label)}).textContent.includes('已解决') && document.body.innerText.includes('已解决 ${session.items.length - 1}/${session.items.length}'), 'single reset did not publish the authoritative pending state');
      if (!row(${JSON.stringify(retainedDecision.label)}).textContent.includes('已解决')) throw new Error('single reset cleared another reviewed item');
    `);
    const afterItemReset = await engine.getMergeSession(run.mergeSessionId);
    assert.equal(afterItemReset.items.find((item) => item.id === resetTarget.id).status, 'pending');
    assert.equal(afterItemReset.items.find((item) => item.id === retainedDecision.id).status, 'resolved');
    assert.equal(afterItemReset.items.find((item) => item.id === retainedDecision.id).resolution, 'left');
    assert.equal((await new (require(path.join(root, 'src/main/import/importRunStore')).ImportRunStore)().get(run.runId)).mergeSummary.resolved, session.items.length - 1);

    await new Promise((resolve) => { mainWindow.webContents.once('did-finish-load', resolve); mainWindow.webContents.reload(); });
    await delay(800);
    await flow(`
      await click('小说'); await click('导入外部小说文件');
      await wait(() => document.querySelector('[data-testid="import-restore-${run.runId}"]'), 'merge recovery entry missing').then((button) => button.click());
      await wait(() => button('继续（冲突检测）') || button('继续'), 'merge review continuation missing after reload');
      (button('继续（冲突检测）') || button('继续')).click(); await sleep(200);
      await wait(() => button('接受并进入合并模式') || button('无冲突，直接导入'), 'merge conflict recovery missing');
      (button('接受并进入合并模式') || button('无冲突，直接导入')).click();
      await wait(() => document.body.innerText.includes('合并模式') && button('接受导入版'), 'merge review did not reopen');
      const row = (label) => [...document.querySelectorAll('button')].find((button) => button.querySelector('span.truncate')?.textContent === label);
      if (row(${JSON.stringify(resetTarget.label)}).textContent.includes('已解决') || !row(${JSON.stringify(retainedDecision.label)}).textContent.includes('已解决')) throw new Error('reloaded merge decisions disagree with durable item reset');
    `);
    await flow(`await click('放弃修改'); await wait(() => document.body.innerText.includes('已解决 0/${session.items.length}'), 'global reset did not clear every reviewed item');`);
    assert.ok((await engine.getMergeSession(run.mergeSessionId)).items.every((item) => item.status === 'pending' && item.resolution === null));
    assert.equal((await new (require(path.join(root, 'src/main/import/importRunStore')).ImportRunStore)().get(run.runId)).mergeSummary.resolved, 0);
    for (const item of session.items) {
      await flow(`const target = [...document.querySelectorAll('button')].find((button) => button.querySelector('span.truncate')?.textContent === ${JSON.stringify(item.label)}); target.click(); await sleep(100); await click('接受导入版');`);
    }
    pass('IMPORT_UI_RESET_single_item_preserves_other_decisions_on_disk_and_reload_then_global_reset_clears_all');
    const applyDecision = engine.applyDecision;
    let releaseChoice;
    engine.applyDecision = async (...args) => { await new Promise((resolve) => { releaseChoice = resolve; }); return applyDecision(...args); };
    try {
      await flow(`const item=[...document.querySelectorAll('button')].find(e=>e.querySelector('span.truncate')?.textContent==='world/lore.md');item.click();await sleep(100);await click('接受导入版');`);
      while (!releaseChoice) await delay(10);
      await flow(`if(!button('保存并退出')?.disabled)throw new Error('formal save enabled before review decision acknowledgement');`);
      await screenshot('merge-choice-awaiting-ack');
    } finally { releaseChoice?.(); engine.applyDecision = applyDecision; }
    await flow(`await wait(()=>button('保存并退出')&&!button('保存并退出').disabled,'review choice acknowledgement not exposed');`);
    pass('IMPORT_UI_STRICT_review_choice_must_acknowledge_before_final_commit');
    await data.writeWorld(targetDir, { lore: '审阅期间用户编辑' });
    await flow(`await click('保存并退出'); await wait(() => document.querySelector('[role="alert"]')?.textContent.includes('审阅后资源已变化'), 'stale-review error missing');`);
    await screenshot('merge-stale-review');
    if (await data.readCharacter(targetDir, 'ui-new')) throw new Error('stale plan partly committed');
    await flow(`await click('继续审阅'); const target = [...document.querySelectorAll('button')].find((button) => button.querySelector('span.truncate')?.textContent === 'world/lore.md'); target.click(); await sleep(100); await click('接受现有版'); await click('保存并退出'); await wait(() => !document.body.innerText.includes('合并模式') && !button('保存中'), 'merge did not exit');`);
    if ((await data.readCharacter(targetDir, 'ui-new'))?.name !== '界面新增角色') throw new Error('new character not saved');
    if ((await data.readWorld(targetDir)).lore !== '审阅期间用户编辑') throw new Error('stale user edit was lost');
    if ((await data.readWorld(targetDir)).places[0]?.description !== '导入描述') throw new Error('resolved place not saved');
    const finalRun = await new (require(path.join(root, 'src/main/import/importRunStore')).ImportRunStore)().get(run.runId);
    if (finalRun.state !== 'completed' || !finalRun.checkpoints.some((item) => item.mergeReceipt)) throw new Error('compatibility merge receipt missing in Saga');
    if ((await data.readCharacter(targetDir, 'ui-same-name-old'))?.personality !== '现有同名渔夫') throw new Error('same-name person overwritten');
    pass('IMPORT_UI6_new_character_and_places_save_with_stale_review_and_durable_saga_receipt');
    await data.writeChapterWithMeta(targetDir, 'chapter-001.md', '界面新增角色在门边观察，随后走入大厅。'.repeat(20), {});
    let extractionFails = true;
    nativeService.runOneShot = async (request) => {
      if (extractionFails) throw new Error('fixture regeneration failure');
      return nativeAnalysisReply(request, [{ id: 'ui-new', name: '界面新增角色', personality: '重新提取的完整候选' }, { id: 'new-two', name: '候选第二角色' }]);
    };
    await flow(`
      window.confirm = () => true;
      const open = await wait(() => document.querySelector('button[title="在编辑器中打开角色卡"]'), 'character tab entry missing'); open.click();
      await wait(() => button('重新生成'), 'regeneration button missing'); await click('重新生成');
      await wait(() => document.body.innerText.includes('fixture regeneration failure'), 'regeneration failure missing');
      if (!document.body.innerText.includes('界面新增角色')) throw new Error('old cards disappeared on failed extraction');
    `);
    if (!(await data.readCharacter(targetDir, 'ui-new'))) throw new Error('failed extraction deleted old card');
    pass('IMPORT_UI7_failed_regeneration_keeps_visible_and_saved_cards');
    extractionFails = false;
    await flow(`await click('重新生成'); await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'regeneration review missing'); if (!document.querySelector('[data-testid="fact-review"]').textContent.includes('候选第二角色')) throw new Error('candidate content missing');`);
    await screenshot('regeneration-review');
    await flow(`await click('拒绝本次变更'); await wait(() => !document.querySelector('[data-testid="fact-review"]'), 'rejected review still open');`);
    if (await data.readCharacter(targetDir, 'new-two')) throw new Error('rejected candidate was saved');
    await flow(`await click('重新生成'); await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'second review missing'); while ([...document.querySelectorAll('[data-testid="fact-review"] select')].some((s) => s.value === '')) {
      const select = [...document.querySelectorAll('[data-testid="fact-review"] select')].find((s) => s.value === '');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '0'); select.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(180); await wait(() => !select.disabled, 'decision save pending');
    } await click('确认并保存已审阅内容'); await wait(() => !document.querySelector('[data-testid="fact-review"]') && document.body.innerText.includes('候选第二角色'), 'approved cards not visible');`);
    if ((await data.readCharacter(targetDir, 'ui-new'))?.personality !== '重新提取的完整候选' || !(await data.readCharacter(targetDir, 'new-two'))) throw new Error('approved regeneration readback failed');
    await screenshot('regeneration-saved');
    pass('IMPORT_UI8_regeneration_review_reject_and_approve_matches_official_readback');


    // Real analyzer + real IPC/review/storage; only the native model transport is deterministic.
    analyzer.startAnalyses = originalStart;
    analyzer.finalizeAnalyses = originalFinalize;
    sourceFile = path.join(fixtureRoot, 'fact-review-book.txt');
    await fs.writeFile(sourceFile, '第1章 事实来源\n\n事实角色十八岁。\n' + '她逐字核对档案。\n'.repeat(8000) + '事实角色二十岁。');
    const requestSizes = [];
    nativeService.runOneShot = async (request) => {
      const { text } = request;
      requestSizes.push(text.length);
      let output;
      if (text.includes('任务：提取角色。')) {
        const lines = request.sourceDocuments.find(doc => doc.name === 'source.txt').text.split('\n');
        const line = lines.findIndex(text => text.includes('事实角色二十岁。')) + 1;
        assert.ok(line, 'expected the final age in the imported chapter');
        const observation = { ranges: [[line, line]] };
        return nativeAnalysisReply(request, [{ id: 'fact-char', name: '事实角色', age: '20' }], {
          chapterCoverage: [{ regionId: 'chapter-001.md', entityIds: ['fact-char'], evidence: observation, notes: '本章结尾给出事实角色二十岁的记录。' }],
        });
      }
      else if (text.includes('任务：提取实际发生')) output = [{ id: 'review-event', title: '界面核对事件', event: '她逐字核对档案。' }];
      else if (text.includes('任务：提取组织')) output = [];
      else if (text.includes('任务：提取世界观。')) output = { isFanwork: false, places: [] };
      else output = '## 审阅材料\n\n事实角色核对档案。';
      return nativeAnalysisReply(request, output);
    };
    await flow(`
      await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件');
      await wait(() => document.body.innerText.includes('解析完成：共'), 'fact source parse missing'); await click('下一步'); await click('选择父目录'); await click('开始导入并分析');
      await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'fact review dialog missing');
      if (!button('确认并保存已审阅内容')?.disabled) throw new Error('unresolved facts can commit');
      if (!button('审阅后创建项目')?.disabled) throw new Error('pending review allows formal creation');
      if (!document.querySelector('select[aria-label="大纲"]') || !document.querySelector('select[aria-label="文风"]')) throw new Error('outline/style content decisions missing');
      const select = document.querySelector('select[aria-label="事实角色 · 年龄"]');
      if (!select || ![...select.options].some((o) => o.value === '0')) throw new Error('source-checked age candidate missing');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '0');
      select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(500);
      const detail = [...document.querySelectorAll('details')].find((d) => d.textContent.includes('正文分片')); if (detail) detail.open = true;
    `);
    await screenshot('fact-review-candidates');
    await flow(`const event = document.querySelector('select[data-review-field-id="timeline/events.jsonl:0"]').closest('section'); const citation = event.querySelector('blockquote'); if (!citation?.textContent.trim()) throw new Error('event checked citations are absent from review UI'); citation.scrollIntoView({ block: 'center' });`);
    await screenshot('timeline-checked-source-review');
    const factProjects = await require(path.join(root, 'src/main/import/stagingProject')).listStagingProjects();
    const factProject = factProjects.find((p) => p.sourceFiles.includes(sourceFile));
    const factRoot = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', factProject.id);
    const reviewApi = require(path.join(root, 'src/main/import/reviewStore'));
    const pendingReview = (await reviewApi.list(factRoot))[0];
    const outlineBaseline = pendingReview.plan.changes.find(change => change.relative === 'outlines/outline.md').before;
    async function assertOutlineUnchanged(dir) {
      const file = path.join(dir, 'outlines/outline.md');
      if (outlineBaseline === null) await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
      else assert.deepEqual(await fs.readFile(file), Buffer.from(outlineBaseline, 'utf8'));
    }
    const styleCandidate = pendingReview.fields.find(field => field.relative === 'style/memory.md').candidates[0];
    if (!styleCandidate.sources[0].citations.some(citation => citation.quoteExists)) throw new Error('Markdown source evidence missing from review');
    if (!pendingReview || pendingReview.decisions['characters/fact-char.json:age'] !== 0) throw new Error('UI decision was not persisted');
    if ((await data.listCharacters(factRoot)).length) throw new Error('unreviewed facts saved early');
    if (await fs.access(path.join(targetParent, 'fact-review-book')).then(() => true, () => false)) throw new Error('fact review was promoted early');
    await new Promise((resolve) => { mainWindow.webContents.once('did-finish-load', resolve); mainWindow.webContents.reload(); });
    await delay(800);
    await flow(`
      await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件');
      await wait(() => button('复用已有结果'), 'duplicate recovery entry missing'); await click('复用已有结果');
      await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'persisted fact review did not reopen');
      if (document.querySelector('select[aria-label="事实角色 · 年龄"]')?.value !== '0') throw new Error('persisted candidate choice was lost');
      const outlineChoice = document.querySelector('select[aria-label="大纲"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(outlineChoice, 'reject'); outlineChoice.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => !outlineChoice.disabled && outlineChoice.value === 'reject', 'outline rejection did not persist');
      while ([...document.querySelectorAll('[data-testid="fact-review"] select')].some((select) => select.value === '')) {
        const select = [...document.querySelectorAll('[data-testid="fact-review"] select')].find((s) => s.value === '');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '0'); select.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(180); await wait(() => !select.disabled, 'decision save did not finish');
      }
    `);
    await screenshot('fact-review-restored');
    await flow(`document.querySelector('select[aria-label="大纲"]').closest('section').scrollIntoView({ block: 'start' });`);
    await screenshot('import-markdown-content-review');
    await flow(`await click('确认并保存已审阅内容'); await wait(() => !document.querySelector('[data-testid="fact-review"]'), 'review did not commit');`);
    if ((await data.readCharacter(factRoot, 'fact-char'))?.age !== '20') throw new Error('selected fact was not saved');
    await assertOutlineUnchanged(factRoot);
    assert.equal(await data.readStyleMemory(factRoot), styleCandidate.value);
    const finalFactReview = await reviewApi.get(factRoot, pendingReview.id);
    if (finalFactReview.state !== 'committed' || !finalFactReview.receipt?.resources?.length) throw new Error('durable fact receipt missing');
    if (!requestSizes.length || requestSizes.some((size) => size > 60000)) throw new Error('total prompt budget exceeded');
    pass('IMPORT_UI9_real_analyzer_fact_review_blocks_early_save_and_restores_choices_after_reload');
    // Reuse restores the original target. Set a new destination through the visible controls if needed.
    await flow(`await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="completed"]') && document.body.innerText.includes('导入成功'), 'reviewed import did not complete');`);
    const factNovel = (await novels.listNovels()).find((n) => n.title === 'fact-review-book');
    if (!factNovel || (await data.readCharacter(factNovel.dir, 'fact-char'))?.age !== '20') throw new Error('promoted facts did not match reviewed bytes');
    await assertOutlineUnchanged(factNovel.dir);
    assert.equal(await data.readStyleMemory(factNovel.dir), styleCandidate.value);
    await screenshot('fact-review-promoted');
    pass('IMPORT_UI10_reviewed_facts_promote_with_selected_value_and_official_readback');
    await flow(`await click('完成'); document.querySelector('button[title="在编辑器中打开大纲"]').click(); await wait(() => document.querySelector('[data-testid="data-tab-edit"][data-resource-type="outline"]'), 'empty master edit entry missing'); document.querySelector('[data-testid="data-tab-edit"]').click(); const input = await wait(() => document.querySelector('[data-testid="data-tab-editor-textarea"]'), 'empty master editor missing'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '空项目首次保存使用规范总纲'); input.dispatchEvent(new Event('input', { bubbles: true })); await sleep(100); document.querySelector('[data-testid="data-tab-save"]').click(); await wait(() => !document.querySelector('[data-testid="data-tab-editor"]') && document.body.innerText.includes('空项目首次保存使用规范总纲'), 'empty master save failed');`);
    assert.equal(await fs.readFile(path.join(factNovel.dir, 'outlines/outline.md'), 'utf8'), '空项目首次保存使用规范总纲');
    await assert.rejects(fs.access(path.join(factNovel.dir, 'outlines/main.md')), { code: 'ENOENT' });
    await fs.unlink(path.join(factNovel.dir, 'outlines/outline.md'));
    await fs.writeFile(path.join(factNovel.dir, 'outlines/main.md'), '旧导入总纲供编辑器与聊天共同使用');
    await fs.mkdir(path.join(factNovel.dir, 'outlines/volume-001'), { recursive: true });
    await fs.writeFile(path.join(factNovel.dir, 'outlines/volume-001/outline.md'), '# 旧总纲测试卷\n\n卷内专有内容');
    await flow(`document.querySelector('button[title="在编辑器中打开世界观"]').click(); await sleep(150); document.querySelector('button[title="在编辑器中打开大纲"]').click(); await wait(() => document.body.innerText.includes('旧导入总纲供编辑器与聊天共同使用'), 'legacy master missing from outline UI');`);
    await flow(`const volume = [...document.querySelectorAll('div.cursor-pointer')].find(el => el.textContent.includes('旧总纲测试卷')); if (!volume) throw new Error('outline volume tree missing'); volume.click(); await wait(() => document.body.innerText.includes('卷内专有内容'), 'volume outline did not open'); const master = [...document.querySelectorAll('div.cursor-pointer')].find(el => el.textContent.trim() === '[#] 总大纲'); master.click(); await wait(() => document.body.innerText.includes('旧导入总纲供编辑器与聊天共同使用'), 'tree master selection ignored legacy authority');`);
    const outlineResources = require('../src/main/mcp/novelResources');
    const outlineMutations = require('../src/main/mcp/mutationService');
    const legacyOutline = await outlineResources.readResource(factNovel, 'outline:master');
    await outlineMutations.applyPrepared(factNovel, await outlineMutations.prepareChanges(factNovel, { reason: '大纲入口一致性回归', changes: [{ resourceRef: 'outline:master', mode: 'replace', baseHash: legacyOutline.sourceHash, content: '聊天批准后的同一旧路径总纲' }] }));
    await flow(`document.querySelector('button[title="在编辑器中打开世界观"]').click(); await sleep(150); document.querySelector('button[title="在编辑器中打开大纲"]').click(); await wait(() => document.body.innerText.includes('聊天批准后的同一旧路径总纲'), 'legacy UI stayed on stale main after MCP save');`);
    await fs.writeFile(path.join(factNovel.dir, 'outlines/outline.md'), '规范总纲优先于旧兼容副本');
    await flow(`document.querySelector('button[title="在编辑器中打开世界观"]').click(); await sleep(150); document.querySelector('button[title="在编辑器中打开大纲"]').click(); await wait(() => document.body.innerText.includes('规范总纲优先于旧兼容副本'), 'canonical master did not win in UI');`);
    assert.equal((await outlineResources.readResource(factNovel, 'outline:master')).content, '规范总纲优先于旧兼容副本');
    await screenshot('outline-master-unified-readback');
    pass('IMPORT_UI_outline_legacy_and_canonical_master_match_MCP_after_approved_save');
    const beforeWeb = await data.readCharacter(factNovel.dir, 'fact-char');
    await data.writeCharacter(factNovel.dir, { ...beforeWeb, isOriginal: false, sourceWork: '测试原作' });
    enrichmentService.enrichCharacters = async (cards, _world, _lang, { onProgress }) => {
      onProgress({ status: 'start', total: cards.length });
      onProgress({ status: 'fetching', characterId: cards[0].id, message: 'PRIVATE-RESEARCH-FIXTURE' });
      await delay(900);
      return cards.map((card) => ({ ...card, _enrichmentStatus: 'partial',
      _proposedFacts: { background: [{ value: '用户逐项确认的原作背景', quote: '页面明确介绍该角色背景', quoteExists: true, citations: [{ quote: '页面明确介绍该角色背景', quoteExists: true }, { quote: '作者限制：不得补写家庭经历。', quoteExists: true }], verbatimValue: false, url: 'https://example.invalid/fact-source' }] },
      _enrichmentEvidence: { url: 'https://example.invalid/fact-source', title: '事实角色', targetCharacter: '事实角色', targetWork: '测试原作', sourceText: '事实角色来自测试原作。页面明确介绍该角色背景。作者限制：不得补写家庭经历。' } }));
    };
    await flow(`
      if (button('完成')) await click('完成');
      const open = await wait(() => document.querySelector('button[title="在编辑器中打开角色卡"]'), 'fact character entry missing'); open.click();
      await wait(() => button('联网补全人设'), 'web enrichment entry missing'); await click('联网补全人设'); await click('启动联网补全');
      await wait(() => document.querySelector('[data-enrichment-character-id="fact-char"]')?.textContent.includes('获取页面'), 'live progress missing on selected character');
      if (document.body.innerText.includes('PRIVATE-RESEARCH-FIXTURE')) throw new Error('raw research details reached the panel');
      await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'web fact review missing');
      if (!document.querySelector('[data-testid="character-enrichment"]')?.textContent.includes('启动联网搜索补全')) throw new Error('candidate completion reset the enrichment panel before review');
      await wait(() => document.body.innerText.includes('确认网页主体及所属作品'), 'identity review missing');
      await wait(() => [...document.querySelectorAll('[data-testid="fact-review"] blockquote')].some(el => el.innerText.includes('作者限制：不得补写家庭经历。')), 'additional citation missing from visible evidence');
    `);
    const webPending = (await reviewApi.list(factNovel.dir)).find((r) => r.kind === 'enrichment');
    if (!webPending || (await data.readCharacter(factNovel.dir, 'fact-char')).background === '用户逐项确认的原作背景') throw new Error('web fact was automatically saved');
    await screenshot('web-fact-review');
    await flow(`
      while ([...document.querySelectorAll('[data-testid="fact-review"] select')].some((s) => s.value === '')) {
        const select = [...document.querySelectorAll('[data-testid="fact-review"] select')].find((s) => s.value === '');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '0'); select.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(180); await wait(() => !select.disabled, 'web decision pending');
      }
      await click('确认并保存已审阅内容'); await wait(() => !document.querySelector('[data-testid="fact-review"]'), 'web review did not close');
      await wait(() => !document.querySelector('[data-testid="character-enrichment"]') && document.body.innerText.includes('用户逐项确认的原作背景'), 'saved review did not close enrichment panel or refresh the card');
    `);
    const reviewedWeb = await data.readCharacter(factNovel.dir, 'fact-char');
    if (reviewedWeb.background !== '用户逐项确认的原作背景' || reviewedWeb._enrichmentStatus !== 'reviewed') throw new Error('web fact receipt/readback mismatch');
    await screenshot('web-fact-saved');
    await flow(`await click('联网补全人设'); await wait(() => document.querySelector('[data-testid="character-enrichment"]'), 'enrichment cannot reopen after save'); await wait(() => button('启动联网补全') && !button('启动联网补全').disabled, 'reopened panel did not finish restoring reviews'); if (document.querySelector('[data-testid="fact-review"]')) throw new Error('committed review reopened as pending'); if (document.querySelector('[data-testid="character-enrichment"]').innerText.includes('尚未确认角色归属')) throw new Error('confirmed character presented as unconfirmed'); await click('关闭');`);
    pass('IMPORT_UI11_web_candidates_require_identity_and_field_decisions_before_visible_official_save');
    const initialWebCandidates = enrichmentService.enrichCharacters;
    enrichmentService.enrichCharacters = async (...args) => (await initialWebCandidates(...args)).map(card => ({ ...card,
      _proposedFacts: { ...card._proposedFacts, background: card._proposedFacts.background.map(candidate => ({ ...candidate, value: '重启后仍待确认的新背景' })) },
    }));
    await flow(`await click('联网补全人设'); await click('启动联网补全'); await wait(() => document.querySelector('[data-testid="fact-review"] select'), 'second web review missing');`);
    const recoverableWebReview = (await reviewApi.list(factNovel.dir)).find(review => review.kind === 'enrichment');
    assert.ok(recoverableWebReview, 'uncommitted web review must remain durable');
    mainWindow.webContents.reload(); await delay(1000);
    await flow(`const open = await wait(() => document.querySelector('button[title="在编辑器中打开角色卡"]'), 'restarted character entry missing'); open.click(); await wait(() => document.querySelector('[data-testid="fact-review"]')?.textContent.includes('重启后仍待确认的新背景'), 'durable enrichment review did not recover');`);
    await screenshot('web-fact-recovered-after-restart');
    await flow(`await click('拒绝本次变更'); await wait(() => !document.querySelector('[data-testid="fact-review"]') && !document.querySelector('[data-testid="character-enrichment"]'), 'rejected recovered review left an idle enrichment modal');`);
    assert.equal((await data.readCharacter(factNovel.dir, 'fact-char')).background, '用户逐项确认的原作背景');
    pass('IMPORT_UI_enrichment_save_closes_reopens_and_pending_review_survives_restart');
    await data.writeStyleMemory(factNovel.dir, '待提交前的文风');
    const offlineApi = require(path.join(root, 'src/main/store/offlineLog'));
    const { hash } = require(path.join(root, 'src/main/codex-runtime/contracts'));
    const pendingOffline = await offlineApi.appendEntry({ novelId: factNovel.id, type: 'style', targetName: '界面待提交文风', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('待提交前的文风'), content: '界面待提交全文'.repeat(300) } });
    await flow(`
      window.dispatchEvent(new Event('offline')); await window.mana.networkStatus.set('offline');
      window.dispatchEvent(new Event('online'));
      await wait(() => button('确认并提交待保存变更'), 'pending offline write button missing');
      const detail = await wait(() => [...document.querySelectorAll('details')].find((d) => d.textContent.includes('界面待提交文风')), 'offline payload preview missing'); detail.open = true;
    `);
    await screenshot('offline-pending-preview');
    await flow(`await click('确认并提交待保存变更'); await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'pending offline commit did not finish');`);
    if (await data.readStyleMemory(factNovel.dir) !== '界面待提交全文'.repeat(300)) throw new Error('pending offline payload lost bytes');
    const pendingReceipt = await require(path.join(root, 'src/main/sync/offlineSync')).syncEntry(factNovel.id, pendingOffline.id);
    if (pendingReceipt.status !== 'committed') throw new Error('pending offline receipt missing');
    pass('IMPORT_UI12_pending_offline_preview_commits_full_payload_with_durable_receipt');

    const scopedA = await offlineApi.appendEntry({ novelId: factNovel.id, type: 'style', action: 'save', targetName: '离线快照仅属甲项目', persistence: 'local_committed', payload: { content: '甲项目记录' } });
    const scopedB = await offlineApi.appendEntry({ novelId: registered.id, type: 'character', action: 'save', targetName: '离线快照仅属乙项目', persistence: 'local_committed', payload: { content: '乙项目记录' } });
    await flow(`
      window.dispatchEvent(new Event('offline')); await window.mana.networkStatus.set('offline');
      window.dispatchEvent(new Event('online'));
      await wait(() => document.body.innerText.includes('离线快照仅属甲项目'), 'online snapshot for project A missing');
      if (document.body.innerText.includes('离线快照仅属乙项目')) throw new Error('project A dialog contains project B data');
      const dialog = button('确认保存记录')?.closest('.fixed.inset-0') || button('确认并提交待保存变更')?.closest('.fixed.inset-0');
      window.__offlineScopedStale = { close: dialog?.querySelector('button'), confirm: button('确认保存记录') || button('确认并提交待保存变更') };
      await window.mana.novel.open(${JSON.stringify(registered.id)});
      await wait(() => document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes(${JSON.stringify(registered.title)}) && document.body.innerText.includes('离线快照仅属乙项目'), 'external project switch did not query project B');
      if (document.body.innerText.includes('离线快照仅属甲项目')) throw new Error('project A data survived in project B dialog');
      window.__offlineScopedStale.close?.click(); window.__offlineScopedStale.confirm?.click(); await sleep(250);
      if (!document.body.innerText.includes('离线快照仅属乙项目') || !document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes(${JSON.stringify(registered.title)})) throw new Error('stale project A action closed project B dialog or changed the current project');
      window.dispatchEvent(new Event('online')); await sleep(200);
      if (!document.body.innerText.includes('离线快照仅属乙项目')) throw new Error('repeated online check replaced the current project snapshot');
    `);
    if (!(await offlineApi.listUnsyncedEntries(factNovel.id)).some(entry => entry.id === scopedA.id) || !(await offlineApi.listUnsyncedEntries(registered.id)).some(entry => entry.id === scopedB.id)) throw new Error('stale project A action changed offline records');
    await screenshot('offline-project-scoped-switch');
    pass('IMPORT_UI_OFFLINE_formal_switch_requeries_snapshot_and_stale_actions_cannot_close_next_project');

    await flow(`
      await click('稍后处理'); window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('online')); await sleep(250);
      if (document.body.innerText.includes('检测到离线编辑记录')) throw new Error('repeated online checks revived a dismissed dialog');
      await switchNovel(${JSON.stringify(factNovel.id)}, ${JSON.stringify(factNovel.title)});
      await wait(() => document.body.innerText.includes('离线快照仅属甲项目'), 'switch back to project A did not load its own snapshot');
      await window.mana.novel.close();
      await wait(() => document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes('未选择小说'), 'workspace switcher did not show no selected novel');
      await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'closing the project did not dismiss the offline dialog');
      window.dispatchEvent(new Event('offline')); await window.mana.networkStatus.set('offline'); await sleep(250);
      window.dispatchEvent(new Event('online')); await sleep(250);
      if (document.body.innerText.includes('检测到离线编辑记录') || document.body.innerText.includes('离线快照仅属甲项目') || document.body.innerText.includes('离线快照仅属乙项目')) throw new Error('online checks displayed records with no project open');
    `);
    if (!(await offlineApi.listUnsyncedEntries(factNovel.id)).some(entry => entry.id === scopedA.id) || !(await offlineApi.listUnsyncedEntries(registered.id)).some(entry => entry.id === scopedB.id)) throw new Error('online checks with no project open changed offline records');
    await flow(`
      await window.mana.novel.open(${JSON.stringify(factNovel.id)});
      await wait(() => document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes(${JSON.stringify(factNovel.title)}) && document.body.innerText.includes('离线快照仅属甲项目'), 'reopened project A did not load its own snapshot');
      window.dispatchEvent(new Event('offline')); await window.mana.networkStatus.set('offline');
      await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'offline event left a project dialog active');
      window.dispatchEvent(new Event('online'));
      await wait(() => document.body.innerText.includes('离线快照仅属甲项目'), 'online recovery did not create a fresh project A snapshot');
      window.confirm = () => true; await click('丢弃');
      await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'project A discard did not close its own dialog');
    `);
    if ((await offlineApi.listUnsyncedEntries(factNovel.id)).some(entry => entry.id === scopedA.id)) throw new Error('project A discard did not remove its own record');
    if (!(await offlineApi.listUnsyncedEntries(registered.id)).some(entry => entry.id === scopedB.id)) throw new Error('project A discard removed project B data');
    await flow(`
      await switchNovel(${JSON.stringify(registered.id)}, ${JSON.stringify(registered.title)});
      await wait(() => document.body.innerText.includes('离线快照仅属乙项目'), 'project B snapshot missing before discard');
      window.confirm = () => true; await click('丢弃');
      await wait(() => !document.body.innerText.includes('检测到离线编辑记录'), 'project B discard did not close');
      await switchNovel(${JSON.stringify(factNovel.id)}, ${JSON.stringify(factNovel.title)});
      await wait(() => document.querySelector('[data-testid="workspace-switcher-trigger"]')?.textContent.includes(${JSON.stringify(factNovel.title)}), 'formal switch back to project A did not finish');
      if (document.body.innerText.includes('检测到离线编辑记录')) throw new Error('empty project snapshot revived an old dialog');
      delete window.__offlineScopedStale;
    `);
    if ((await offlineApi.listUnsyncedEntries(registered.id)).some(entry => entry.id === scopedB.id)) throw new Error('project B discard did not remove its own record');
    pass('IMPORT_UI_OFFLINE_repeated_online_offline_and_discard_stay_bound_to_visible_project');

    const stagingApi = require(path.join(root, 'src/main/import/stagingStorage'));
    const runsApi = new (require(path.join(root, 'src/main/import/importRunStore')).ImportRunStore)();
    const promotionApi = require(path.join(root, 'src/main/import/promotionTransactions'));
    analyzer.startAnalyses = async (dir) => { analysisDir = dir; return { chunkCount: 1 }; };
    analyzer.finalizeAnalyses = async () => ({ status: 'partial', domains: [{ taskId: 'world', status: 'partial' }], chunkCount: 1 });
    async function beginP1Import(name, facts = false, complete = false) {
      sourceFile = path.join(fixtureRoot, name + '.txt');
      await fs.writeFile(sourceFile, '第1章 事务边界\n\n完整流程必须保留原有事件和地点，以及提交回执。\n');
      await flow(`
        if (button('完成')) await click('完成'); else await closeImport();
        await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件');
        await wait(() => document.body.innerText.includes('解析完成：共'), 'P1 parse missing'); await click('下一步'); await click('选择父目录'); await click('开始导入并分析');
        await wait(() => ${facts ? "document.querySelector('[data-testid=\"fact-review\"] select')" : complete ? "document.body.innerText.includes('AI 分析完成')" : "document.querySelector('[data-testid=\"import-partial-analysis\"]')"}, 'P1 review missing');
      `);
      const project = (await stagingApi.listStagingProjects()).find((p) => p.sourceFiles.includes(sourceFile));
      if (!project) throw new Error('P1 staging project missing');
      return { run: await runsApi.findByImportId(project.id), stagingDir: path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', project.id), target: path.join(targetParent, name) };
    }
    const partialFinalize = analyzer.finalizeAnalyses;
    let existingEventBaseline;
    analyzer.finalizeAnalyses = async () => {
      await data.replaceTimeline(analysisDir, [{ id: 'ui-existing-event', title: '界面原有事件', description: '用户已确认的旧事件' }]);
      existingEventBaseline = await data.listTimeline(analysisDir);
      const world = { schemaVersion: 1, lore: '界面旧世界', places: [{ id: 'ui-existing-place', name: '界面原有地点', description: '用户原有地点说明' }] };
      await fs.writeFile(path.join(analysisDir, 'world/meta.json'), JSON.stringify(world));
      await fs.writeFile(path.join(analysisDir, 'world/places.json'), JSON.stringify({ places: world.places }));
      const plans = require(path.join(root, 'src/main/import/resourcePlan'));
      const proposed = { ...world, places: [{ id: 'ui-existing-place', name: '应拒绝的地点名称', description: '应拒绝的地点说明', _analysisCandidates: { name: [{ value: '应拒绝的地点名称' }], description: [{ value: '应拒绝的地点说明' }] } }] };
      const changes = [{ ...await plans.snapshot(analysisDir, 'timeline/events.jsonl'), after: JSON.stringify({ id: 'ui-existing-event', title: '应拒绝的事件', description: '错误候选' }) + '\n' },
        { ...await plans.snapshot(analysisDir, 'world/meta.json'), after: JSON.stringify(proposed) },
        { ...await plans.snapshot(analysisDir, 'world/places.json'), after: JSON.stringify({ places: proposed.places }) }];
      const review = await reviewApi.create(analysisDir, { kind: 'analysis', fields: reviewApi.fieldsForChanges(changes), plan: { changes } });
      const summary = { status: 'partial', reviewId: review.id, reviewState: 'review', domains: [{ taskId: 'world', status: 'complete' }] };
      await require(path.join(root, 'src/main/store/jsonStore')).writeJson(path.join(analysisDir, '.mana/analysis-summary.json'), summary);
      return summary;
    };
    const existingFacts = await beginP1Import('p1-existing-facts', true);
    const existingReview = (await reviewApi.list(existingFacts.stagingDir))[0];
    await screenshot('p1-existing-facts-review');
    for (const field of existingReview.fields) await flow(`
      const select = [...document.querySelectorAll('[data-testid="fact-review"] select')].find((s) => s.getAttribute('aria-label') === ${JSON.stringify(field.label)});
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'reject'); select.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => !select.disabled && select.value === 'reject', 'rejected decision not durable');
    `);
    await flow(`await click('确认并保存已审阅内容'); await wait(() => !document.querySelector('[data-testid="fact-review"]'), 'existing facts did not commit'); await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="completed"]') && document.body.innerText.includes('导入成功'), 'existing facts promotion failed');`);
    assert.deepEqual(await data.listTimeline(existingFacts.target), existingEventBaseline, 'reject must preserve every original event field');
    if ((await data.readWorld(existingFacts.target)).places[0]?.name !== '界面原有地点') throw new Error('reject deleted or changed the existing place');
    await flow(`if (![...document.querySelectorAll('span.text-white')].some((span) => span.textContent === 'p1-existing-facts')) throw new Error('completion title does not match the formal project');`);
    await screenshot('p1-existing-facts-saved');
    await flow(`await click('完成'); const world = await wait(() => document.querySelector('button[title="在编辑器中打开世界观"]'), 'formal world tab missing'); world.click(); await wait(() => document.body.innerText.includes('界面原有地点') && document.body.innerText.includes('用户原有地点说明'), 'preserved place not visible in formal project');`);
    await screenshot('p1-existing-place-visible');
    await flow(`document.querySelector('button[title="在编辑器中打开时间线"]').click(); await wait(() => document.body.innerText.includes('用户已确认的旧事件'), 'preserved event not visible in formal project');`);
    await screenshot('p1-existing-event-visible');
    pass('IMPORT_UI13_existing_event_and_place_rejection_preserves_formal_data');
    analyzer.finalizeAnalyses = partialFinalize;

    const recovery = await beginP1Import('p1-recovery');
    const originalRename = fs.rename; let injected = false;
    fs.rename = async (a, b, ...args) => { await originalRename(a, b, ...args); if (!injected && b === recovery.target) { injected = true; throw Object.assign(new Error('测试：目录就位后中断'), { code: 'EIO' }); } };
    try {
      await flow(`await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="interrupted"]'), 'interrupted decided promotion not visible');`);
    } finally { fs.rename = originalRename; }
    const originalProjectId = JSON.parse(await fs.readFile(path.join(recovery.target, 'novel.json'))).id;
    await screenshot('p1-promotion-interrupted');
    mainWindow.webContents.reload(); await delay(1000);
    await flow(`await click('小说'); await click('导入外部小说文件'); await wait(() => document.querySelector('[data-testid="import-restore-${recovery.run.runId}"]'), 'durable recovery entry missing').then((b) => b.click()); await wait(() => document.querySelector('[data-testid="import-run-resume"]'), 'promotion resume button missing'); await click('从检查点恢复'); await wait(() => document.querySelector('[data-import-state="completed"]') && document.body.innerText.includes('导入成功'), 'promotion resume failed');`);
    const resumed = await runsApi.get(recovery.run.runId);
    if (resumed.result.id !== originalProjectId || !resumed.result.receipt?.operationId || (await novels.listNovels()).filter((n) => n.dir === recovery.target).length !== 1) throw new Error('recovery duplicated or lost the original promotion receipt');
    await flow(`document.querySelector('[data-testid="import-promotion-receipt"]').open = true;`);
    await screenshot('p1-promotion-recovered');
    pass('IMPORT_UI14_interrupted_promotion_reload_restore_resume_same_project_and_receipt');

    async function cancelAtBoundary(name, method, predicate, committed, complete = false) {
      let fixture = { target: path.join(targetParent, name), stagingDir: '' };
      const original = fs[method]; let reached, release, once = true;
      const boundary = new Promise((resolve) => { reached = resolve; }); const barrier = new Promise((resolve) => { release = resolve; });
      fs[method] = async (...args) => { const result = await original(...args); if (once && predicate(fixture, ...args)) { once = false; reached(); await barrier; } return result; };
      try {
        fixture = await beginP1Import(name, false, complete);
        await flow(`await click('审阅后创建项目');`);
        await boundary;
        await flow(`const cancel = document.querySelector('[data-testid="import-run-cancel"]'); if (!cancel || cancel.disabled) throw new Error('cancel unavailable at commit boundary'); cancel.click(); await wait(() => document.body.innerText.includes('正在核对取消与保存结果'), 'cancellation feedback missing');`);
        const deadline = Date.now() + 5000;
        while (!await fs.access(path.join(process.env.MANA_USER_DATA_ROOT, 'import-promotion-requests', fixture.run.importId, 'cancel.json')).then(() => true, () => false)) { if (Date.now() > deadline) throw new Error('durable cancel request missing'); await delay(40); }
        release();
        await flow(`await wait(() => document.querySelector('[data-import-state="${committed ? 'completed' : 'cancelled'}"]') && ${committed ? "document.body.innerText.includes('取消请求到达时项目已提交') && document.querySelector('[data-testid=\"import-promotion-receipt\"]')" : "document.querySelector('[data-testid=\"import-cancelled\"]')"}, 'cancel/commit outcome or receipt missing');`);
        const durable = await runsApi.get(fixture.run.runId);
        if (durable.state !== (committed ? 'completed' : 'cancelled')) throw new Error('visible and durable cancellation states differ');
        const registered = (await novels.listNovels()).filter((n) => n.dir === fixture.target);
        if (registered.length !== (committed ? 1 : 0)) throw new Error('cancellation disagrees with formal registry');
        if (committed && !durable.result?.receipt?.operationId) throw new Error('commit receipt lost to cancellation');
        if (!committed && await fs.access(fixture.target).then(() => true, () => false)) throw new Error('cancelled operation created a formal directory');
        if ((await promotionApi.get(fixture.run.importId)).state !== (committed ? 'committed' : 'cancelled')) throw new Error('promotion ledger and run terminal disagree');
        if (committed) await flow(`document.querySelector('[data-testid="import-promotion-receipt"]').open = true;`);
        await screenshot(name);
      } finally { release(); fs[method] = original; }
    }
    await cancelAtBoundary('p1-cancel-after-commit', 'rename', (fixture, _a, b) => b === fixture.target, true);
    pass('IMPORT_UI15_cancel_after_commit_reports_actual_project_and_receipt');
    await cancelAtBoundary('p1-cancel-before-commit', 'copyFile', (fixture, a) => String(a).startsWith(fixture.stagingDir) && String(a).endsWith('chapter-001.md'), false);
    pass('IMPORT_UI16_cancel_before_commit_creates_no_formal_project');
    analyzer.finalizeAnalyses = async () => ({ status: 'complete', chunkCount: 1 });
    await cancelAtBoundary('p1-cancel-complete-analysis', 'copyFile', (_fixture, a) => String(a).endsWith('chapter-001.md'), false, true);
    pass('IMPORT_UI17_complete_analysis_explicit_promotion_cancel_keeps_the_cancelled_view');
    analyzer.finalizeAnalyses = partialFinalize;
    await cancelAtBoundary('p1-cancel-at-decision', 'rename', (_fixture, _a, b) => String(b).endsWith('/reservation.json'), false);
    pass('IMPORT_UI18_durable_cancel_before_decision_wins_after_target_reservation');

    analyzer.finalizeAnalyses = async () => {
      const old = { lore: '名称审阅旧世界', places: [{ name: '古城', description: '用户旧说明', custom: '保留字段' }] };
      await fs.writeFile(path.join(analysisDir, 'world/meta.json'), JSON.stringify(old));
      await fs.writeFile(path.join(analysisDir, 'world/places.json'), JSON.stringify({ places: old.places }));
      // Explicit alternatives for an ID-less bound entity, not inferred identity from labels.
      const world = { lore: old.lore, places: [{ name: '古城', description: null,
        _analysisCandidates: { name: [{ value: '古城' }, { value: '古 城' }],
          description: [{ value: '候选说明甲' }, { value: '候选说明乙' }] } }] };
      const plans = require(path.join(root, 'src/main/import/resourcePlan'));
      const reviewApi = require(path.join(root, 'src/main/import/reviewStore'));
      const changes = [{ ...await plans.snapshot(analysisDir, 'world/meta.json'), after: JSON.stringify(world) }, { ...await plans.snapshot(analysisDir, 'world/places.json'), after: JSON.stringify({ places: world.places }) }];
      const review = await reviewApi.create(analysisDir, { kind: 'analysis', fields: reviewApi.fieldsForChanges(changes), plan: { changes } });
      return { status: 'partial', reviewState: 'review', reviewId: review.id, domains: [{ taskId: 'world', status: 'partial' }] };
    };
    const renamed = await beginP1Import('authority-name-review', true);
    await flow(`while ([...document.querySelectorAll('[data-testid="fact-review"] select')].some((s) => s.value === '')) {
      const select = [...document.querySelectorAll('[data-testid="fact-review"] select')].find((s) => s.value === '');
      const label = select.getAttribute('aria-label'); const choice = label.includes('古城') && label.includes('姓名') ? '1' : label.includes('古城') && label.includes('描述') ? 'reject' : '0';
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, choice); select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(180); await wait(() => !select.disabled, 'name decision pending');
    }`);
    await screenshot('authority-name-review');
    await flow(`await click('确认并保存已审阅内容'); await wait(() => !document.querySelector('[data-testid="fact-review"]'), 'alternative name failed to save'); await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="completed"]'), 'renamed place not promoted'); await click('完成'); document.querySelector('button[title="在编辑器中打开世界观"]').click(); await wait(() => document.body.innerText.includes('古 城') && document.body.innerText.includes('用户旧说明'), 'renamed place or rejected original description missing');`);
    const renamedPlace = (await data.readWorld(renamed.target)).places[0];
    if (renamedPlace.name !== '古 城' || renamedPlace.description !== '用户旧说明' || renamedPlace.custom !== '保留字段') throw new Error('immutable place operation lost its original field binding');
    await screenshot('authority-name-saved');
    pass('IMPORT_UI19_alternative_name_keeps_original_rejected_fields_through_formal_readback');

    analyzer.finalizeAnalyses = partialFinalize;
    const failedImport = await beginP1Import('authority-failed-cancel'); const copyFile = fs.copyFile;
    fs.copyFile = async (...args) => { if (String(args[0]).endsWith('chapter-001.md')) throw Object.assign(new Error('测试：准备复制失败'), { code: 'EIO' }); return copyFile(...args); };
    try { await flow(`await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="failed"]') && document.body.innerText.includes('测试：准备复制失败'), 'retryable preparation failure missing');`); }
    finally { fs.copyFile = copyFile; }
    await screenshot('authority-failed-preparation');
    await flow(`document.querySelector('[data-testid="import-run-cancel"]').click(); await wait(() => document.querySelector('[data-import-state="cancelled"]') && document.querySelector('[data-testid="import-cancelled"]'), 'failed run did not cancel');`);
    if ((await runsApi.get(failedImport.run.runId)).state !== 'cancelled' || (await promotionApi.get(failedImport.run.importId)).state !== 'cancelled' || await fs.access(failedImport.target).then(() => true, () => false)) throw new Error('failed cancellation has conflicting durable outcomes');
    await screenshot('authority-failed-cancelled');
    pass('IMPORT_UI20_failed_preparation_cancel_has_one_visible_and_durable_terminal');

    async function mergeBoundary(name, committed) {
      sourceFile = path.join(fixtureRoot, name + '.txt'); await fs.writeFile(sourceFile, '第1章 合并边界\n\n' + name + ' 的完整待提交正文。\n');
      analyzer.finalizeAnalyses = async () => ({ status: 'complete', chunkCount: 1 });
      const before = await fs.readFile(path.join(targetDir, 'chapters/chapter-001.md'), 'utf8');
      await flow(`await closeImport(); await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件'); await wait(() => document.body.innerText.includes('解析完成：共'), 'merge boundary parse missing');
        document.querySelector('input[name="targetMode"][value="existing"]').click(); await sleep(150); const select = [...document.querySelectorAll('select')].find((item) => visible(item) && [...item.options].some((option) => option.value === ${JSON.stringify(registered.id)}));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(registered.id)}); select.dispatchEvent(new Event('change', { bubbles: true })); await sleep(150); await click('下一步'); await click('确认导入并自动分析');
        await wait(() => button('继续（冲突检测）') || button('继续'), 'merge boundary analysis missing'); (button('继续（冲突检测）') || button('继续')).click(); await sleep(200);
        await wait(() => button('接受并进入合并模式') || button('无冲突，直接导入'), 'merge boundary conflicts missing'); (button('接受并进入合并模式') || button('无冲突，直接导入')).click(); await wait(() => button('接受导入版'), 'merge boundary editor missing');`);
      const source = (await stagingApi.listStagingProjects()).find((p) => p.sourceFiles.includes(sourceFile)); const run = await runsApi.findByImportId(source.id);
      const session = await engine.getMergeSession(run.mergeSessionId);
      for (const item of session.items) await flow(`const item = [...document.querySelectorAll('button')].find((b) => b.querySelector('span.truncate')?.textContent === ${JSON.stringify(item.label)}); item.click(); await sleep(100); await click('接受导入版');`);
      const execute = engine.executeMerge, rename = fs.rename; let reached, release, settled, once = true;
      const boundary = new Promise((r) => { reached = r; }), barrier = new Promise((r) => { release = r; }), done = new Promise((r) => { settled = r; });
      if (committed) fs.rename = async (a, b, ...args) => { const result = await rename(a, b, ...args); if (once && b === path.join(require('node:fs').realpathSync(targetDir), 'chapters/chapter-001.md')) { once = false; reached(); await barrier; } return result; };
      engine.executeMerge = async (id, authority) => { try { return await execute(id, committed ? authority : { ...authority, decide: async (d) => { reached(); await barrier; return authority.decide(d); } }); } finally { settled(); } };
      try {
        await flow(`await click('保存并退出');`); await boundary;
        await flow(`await click('取消本次导入');`);
        if (committed) {
          const deadline = Date.now() + 5000; while ((await runsApi.get(run.runId)).cancelOutcome !== 'already_committed') { if (Date.now() > deadline) throw new Error('merge commit cancellation not arbitrated'); await delay(30); }
        } else {
          await flow(`await wait(() => document.querySelector('[data-testid="merge-import-outcome"][data-import-state="cancelled"]'), 'merge cancellation not acknowledged');`);
          if (await fs.readFile(path.join(targetDir, 'chapters/chapter-001.md'), 'utf8') !== before) throw new Error('merge wrote before its cancellation acknowledgement');
        }
        release(); await done;
        await flow(`await wait(() => document.querySelector('[data-testid="merge-import-outcome"][data-import-state="${committed ? 'completed' : 'cancelled'}"]'), 'late merge response changed its authoritative outcome'); if (${committed} && document.querySelector('[data-testid="merge-import-outcome"] details')) document.querySelector('[data-testid="merge-import-outcome"] details').open = true;`);
        const final = await runsApi.get(run.runId), text = await fs.readFile(path.join(targetDir, 'chapters/chapter-001.md'), 'utf8');
        if (final.state !== (committed ? 'completed' : 'cancelled') || (committed ? !text.includes(name) || !final.result?.receipt : text !== before || final.commitDecision)) throw new Error('merge final data, decision or receipt disagrees with cancellation');
        await screenshot(name); await flow(`await click('关闭合并结果');`);
      } finally { release(); engine.executeMerge = execute; fs.rename = rename; }
    }
    await mergeBoundary('authority-merge-cancel-before', false);
    pass('IMPORT_UI21_pending_compatibility_merge_cannot_write_after_acknowledged_cancellation');
    await mergeBoundary('authority-merge-cancel-after', true);
    pass('IMPORT_UI22_decided_merge_cancellation_reports_saved_data_and_original_receipt');

    analyzer.finalizeAnalyses = partialFinalize;
    sourceFile = path.join(fixtureRoot, 'authority-source-recovery.txt'); await fs.writeFile(sourceFile, '第1章 来源恢复\n\n来源快照重载之后仍完整。\n');
    const createStaging = stagingApi.createStagingProject; let sourceFault = true;
    stagingApi.createStagingProject = async (...args) => { if (sourceFault) { sourceFault = false; throw Object.assign(new Error('测试：暂存创建前中断'), { code: 'EIO' }); } return createStaging(...args); };
    try {
      await flow(`await click('小说'); await click('导入外部小说文件'); await click('点击选择文件'); await click('解析文件'); await wait(() => document.body.innerText.includes('解析完成：共'), 'source recovery parse missing'); await click('下一步'); await click('选择父目录'); await click('开始导入并分析');
        await wait(() => document.querySelector('[data-import-state="failed"]') && document.body.innerText.includes('测试：暂存创建前中断'), 'source failure not visible');`);
    } finally { stagingApi.createStagingProject = createStaging; }
    const sourceRun = (await runsApi.listActive()).find((r) => r.sourceFiles.includes(sourceFile));
    if (!sourceRun || sourceRun.importId || !sourceRun.parsed?.chapters?.length) throw new Error('source checkpoint should precede staging identity');
    await screenshot('authority-source-interrupted');
    mainWindow.webContents.reload(); await delay(1000);
    await flow(`await click('小说'); await click('导入外部小说文件'); await wait(() => document.querySelector('[data-testid="import-restore-${sourceRun.runId}"]'), 'pre-staging recovery entry missing').then((b) => b.click()); await wait(() => document.querySelector('[data-testid="import-partial-analysis"]'), 'saved source did not resume through analysis'); await click('审阅后创建项目'); await wait(() => document.querySelector('[data-import-state="completed"]') && document.body.innerText.includes('导入成功') && !document.querySelector('[data-testid="import-partial-analysis"]') && !button('审阅后创建项目'), 'completed recovery still displays partial analysis/create action'); document.querySelector('[data-testid="import-promotion-receipt"]').open = true;`);
    const sourceResult = await runsApi.get(sourceRun.runId);
    if (!sourceResult.result?.receipt || !(await fs.readFile(path.join(sourceResult.result.dir, 'chapters/chapter-001.md'), 'utf8')).includes('来源快照重载之后仍完整。')) throw new Error('source snapshot or receipt lost during recovery');
    const meta = JSON.parse(await fs.readFile(path.join(sourceResult.result.dir, 'novel.json')));
    assert.deepEqual(meta.fanwork, sourceRun.parsed.metadata.fanwork || { hasFanwork: null, referencedWorks: [] });
    await screenshot('authority-source-recovered');
    pass('IMPORT_UI23_pre_staging_checkpoint_reload_keeps_source_metadata_and_formal_receipt');

    // A stale recovery list can still contain an already committed run. Formal
    // completion must not depend on temporary staging or successfully opening it.
    const runStoreModule = require('../src/main/import/importRunStore');
    const completedMerge = (await new runStoreModule.ImportRunStore()._list()).find((run) => run.state === 'completed' && run.targetNovelId);
    assert.ok(completedMerge, 'existing-target completed run from the preceding real merge workflow');
    const listActive = runStoreModule.ImportRunStore.prototype.listActive;
    const getStaging = stagingApi.getStagingProject;
    const novelStore = require('../src/main/store/novels');
    const openNovel = novelStore.openNovel;
    runStoreModule.ImportRunStore.prototype.listActive = async () => [completedMerge];
    stagingApi.getStagingProject = async (id) => { if (id === completedMerge.importId) throw new Error('test: completed staging unavailable'); return getStaging(id); };
    novelStore.openNovel = async (id) => { if (id === completedMerge.result.id) throw new Error('test: editor open failed after commit'); return openNovel(id); };
    try {
      await flow(`await click('完成');await click('小说');await click('导入外部小说文件');await wait(()=>document.querySelector('[data-testid="import-restore-${completedMerge.runId}"]'),'stale recovery entry');document.querySelector('[data-testid="import-restore-${completedMerge.runId}"]').click();await wait(()=>document.body.innerText.includes('导入成功'),'formal success survives missing staging/open failure');const text=document.body.innerText;if(!text.includes('项目资料已保存')||text.includes('临时项目已创建')||text.includes('审阅后创建项目'))throw new Error('completed existing target is misrepresented');if(!document.querySelector('[data-testid="import-promotion-receipt"]'))throw new Error('completed receipt missing');`);
      assert.deepEqual((await runsApi.get(completedMerge.runId)).result.receipt, completedMerge.result.receipt);
      await screenshot('completed-existing-staging-unavailable');
      pass('IMPORT_UI24_completed_existing_recovery_uses_formal_receipt_without_staging_or_editor_success');
    } finally {
      runStoreModule.ImportRunStore.prototype.listActive = listActive;
      stagingApi.getStagingProject = getStaging;
      novelStore.openNovel = openNovel;
    }

  } catch (error) {
    const failureShot = path.join(artifactDir, 'failure.png');
    await fs.writeFile(failureShot, (await mainWindow.capturePage(undefined, { stayHidden: true })).toPNG());
    console.log('TEST_SCREENSHOT ' + failureShot);
    fail('IMPORT_UI_FLOW', error);
    console.log(error?.stack || error);
  } finally {
    dialog.showOpenDialog = originalDialog;
    analyzer.startAnalyses = originalStart;
    analyzer.finalizeAnalyses = originalFinalize;
    nativeService.runOneShot = originalOneShot;
    enrichmentService.enrichCharacters = originalEnrich;
  }
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  return results;
}

module.exports = { runImportSagaUiRegressionTest };
