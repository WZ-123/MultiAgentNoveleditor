'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const root = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'mana-data-import-safety-'));
process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
const handlers = new Map();
let capturedRequests = [], capturedSources = [];
const analysisDocuments = [];
let mode = 'complete', active = 0, peak = 0, contextObserved = false, searchCalls = 0, modelGate = null;
function holdModel(task) {
  const gate = { task, entered: Promise.withResolvers(), release: Promise.withResolvers() };
  modelGate = gate;
  return { entered: gate.entered.promise, release: gate.release.resolve };
}
async function awaitModelGate(task) {
  if (modelGate?.task !== task) return;
  modelGate.entered.resolve();
  await modelGate.release.promise;
}
const outputs = {
  characters: [{ id: 'same', name: '甲', age: '18', evidence: '甲十八岁' }, { id: 'same-b', name: '乙' }],
  factions: [{ name: '远方同盟', goals: '守护' }], timeline: [{ title: '开门', event: '甲推开门', evidence: '甲推开门' }],
  world: { timeSetting: '纪元十年', location: '河谷', society: '城邦', rules: '不可飞行', isFanwork: true, referencedWorks: ['测试原作'], places: [{ name: '河谷', type: '区域', description: '河岸' }] },
  outline: '## 故事梗概\n\n甲推开门。', style: '## 叙述视角\n\n第三人称。',
};
function taskFor(text) {
  if (text.includes('任务：提取角色。')) return 'characters';
  if (text.includes('任务：提取组织')) return 'factions';
  if (text.includes('任务：提取实际发生')) return 'timeline';
  if (text.includes('任务：提取世界观。')) return 'world';
  if (text.includes('任务：整理有原文')) return 'outline';
  if (text.includes('任务：分析原文的叙述')) return 'style';
  if (text.includes(require('../src/main/import/styleAnalysis').STYLE_INSTRUCTION)) return 'style';
  if (text.includes('以下小说文本中出现了哪些角色')) return 'characters';
  if (text.includes('以下小说文本中出现了哪些势力')) return 'factions';
  if (text.includes('以下小说文本中发生了哪些重要事件')) return 'timeline';
  if (text.includes('分析以下小说的世界观')) return 'world';
  if (text.includes('从以下小说文本中提取剧情大纲')) return 'outline';
  if (text.includes('分析以下小说的写作风格')) return 'style';
  return 'web';
}
const provider = { sendMessage: async ({ messages, abortSignal, inspectResult, maxTurns, sourceDocuments }) => {
  active++; peak = Math.max(peak, active);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (abortSignal?.aborted) throw abortSignal.reason;
    const text = messages[0].content[0].text, styleObservation=text.includes('你是并行文风观察任务'),styleVerification=sourceDocuments?.some(d=>d.name==='observations.txt'),task=styleObservation||styleVerification?'style':taskFor(text);
    await awaitModelGate(task);
    capturedRequests.push(text);
    if (text.includes('前面章节已出现的角色：甲')) contextObserved = true;
    if (mode === 'failed') throw new Error('fixture provider failed');
    let output = outputs[task];
    if (task === 'web') output = { appearance: '蓝发，绿眼，身高160cm', hairColor: '蓝发', eyeColor: '绿眼', height: '160cm', personality: '认真严谨且乐于帮助别人，总是在别人遇到困难时主动伸出援手，坚守自己的信念', evidence: {} };
    if (mode === 'long-web' && task === 'web') output.background = text.includes('末页背景原文') ? '末页背景原文' : '';
    if (!inspectResult && mode === 'truncated' && task === 'characters') return { content: [{ type: 'text', text: '[{"id":"x","name":"可恢复"},{"id":"' }] };
    if (mode === 'partial' && task === 'world') throw new Error('world task failed');
    if (mode === 'markdown-only' && !['outline', 'style'].includes(task)) throw new Error('fixture structured domain unavailable');
    if (inspectResult) {
      const source = sourceDocuments[0].text;
      capturedSources.push(source);
      if (task !== 'style') analysisDocuments.push({ task, source, verification: sourceDocuments.some(doc => doc.name === 'candidate.txt') });
      contextObserved = true;
      if(styleObservation||styleVerification){const lines=source.split('\n'),line=lines.findIndex(l=>l.trim()&&!l.startsWith('【'))+1;const body=styleObservation?{observations:[{text:'第三人称观察',evidence:{ranges:[[line,line]]}}],authorConstraints:[]}:{data:outputs.style,claims:require('./fixtures/style-profile.cjs').claims(source),authorConstraints:[],evidence:{ranges:[[line,line]]},verification:{status:'supported',sourceChecked:true}};const repair=await inspectResult({text:JSON.stringify(body),threadId:'fixture-style',turnId:'1',items:[{type:'commandExecution',status:'completed'}]});assert.equal(repair,null);return {content:[{type:'text',text:JSON.stringify(body)}]};}

      const quote = source.slice(0,8);
      const cited = obj => ({...obj,evidence:Object.fromEntries(Object.keys(obj).filter(k=>k!=='evidence').map(k=>[k,{quote}]))});
      const value = typeof output==='string' ? output : Array.isArray(output) ? output.map(cited) : cited(output);
      let count=1;
      for(let round=0;round<maxTurns;round++) {
        const body = mode==='truncated' && task==='characters' ? '[{"name":"可恢复"},{' : JSON.stringify({data:value,...(task==='characters'?{chapterCoverage:require('../src/main/import/characterCoverage').regions(source).map(region=>({regionId:region.id,entityIds:value.map(p=>p.id),evidence:{ranges:[[region.startLine,region.endLine]]},notes:'Fixture partition checked'}))}:{}),authorConstraints:[],evidence:{quote},verification:{status:'supported',sourceChecked:true}});
        const next=await inspectResult({text:body,threadId:'fixture-'+task,turnId:String(round),items:[{type:'commandExecution',status:'completed'}]});
        if(!next)return {content:[{type:'text',text:body}]};
        capturedRequests.push(next);
        if(next.startsWith('来源分片 ')){count++;contextObserved=true;}
      }
      throw new Error('fixture verification exhausted');
    }
    return { content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }] };
  } finally { active--; }
} };
let failOfflineIndexWrite = false, offlineTransactions = 0, offlineIndexWrites = 0, offlineIndexWritesInProjectTransaction = 0, offlineProjectTransactionDepth = 0;
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'electron') return { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, webContents: { getAllWebContents: () => [] } };
  if (parent?.filename.endsWith('nativeCharacterResearch.js') && request === '../codex-runtime') return {getCodexSessionService:()=>({runOneShot:async request=>{
    await awaitModelGate('web');
    capturedRequests.push(request.text);
    return require('./fixtures/native-web-candidate').completeResearch(request,mode==='long-web'?{background:'末页背景原文'}:{appearance:'蓝发，绿眼，身高160cm'});
  }})};
  if (request.endsWith('/nativeProvider')) return { createNativeCodexProvider: async () => ({ provider, tier: 'fixture' }) };
  if (parent?.filename.endsWith('characterEnricher.js') && request === './culturalSphere') return { detectSphere: async () => ({ sphere: 'global', label: 'fixture', source: 'fixture' }), searchLanguage: () => 'zh' };
  if (parent?.filename.endsWith('characterEnricher.js') && request === '../modelConfig') return {activeRoute:async()=>({connection:{kind:'api',baseUrl:'https://example.invalid'},model:{id:'fixture'}})};
  if (parent?.filename.endsWith('nativeCharacterResearch.js') && request === './nativeResearchTools') return {createResearchTools:()=>require('./fixtures/native-web-candidate').researchTools(async(tool,args)=>{
    if(tool==='search_web'){searchCalls++;if(args.query.includes('"name":"失败者"'))throw Error('search failed');}
    const text='正确角色 测试原作 蓝发，绿眼，身高160cm 认真严谨且乐于帮助别人，总是在别人遇到困难时主动伸出援手，坚守自己的信念。'.repeat(8)+(mode==='long-web'?'资料段落。'.repeat(6000)+'末页背景原文':'');
    if(tool==='fetch_web')capturedSources.push(text);
    return {url:'https://example.invalid/测试原作',title:'正确角色',text};
  })};
  if (parent?.filename.endsWith('offlineLog.js') && request === './jsonStore') {
    const store = originalLoad.call(this, request, parent, isMain);
    return { ...store, writeJson: async (file, ...args) => {
      if (String(file) === path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs', 'index.json')) {
        offlineIndexWrites++;
        if (failOfflineIndexWrite) throw new Error('fixture offline index write failed');
        if (offlineProjectTransactionDepth > 0) offlineIndexWritesInProjectTransaction++;
      }
      return store.writeJson(file, ...args);
    } };
  }
  if (parent?.filename.endsWith('offlineSync.js') && request === '../store/projectTransactions') {
    const transactions = originalLoad.call(this, request, parent, isMain);
    return { ...transactions, transaction: (dir, callback, options) => transactions.transaction(dir, async (...args) => {
      offlineTransactions++;
      offlineProjectTransactionDepth++;
      try { return await callback(...args); } finally { offlineProjectTransactionDepth--; }
    }, options) };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const data = require('../src/main/store/novelData');
const novels = require('../src/main/store/novels');
const staging = require('../src/main/import/stagingProject');
const analyzer = require('../src/main/import/analyzer');
const updates = require('../src/main/import/characterUpdates');
const reviews = require('../src/main/import/reviewStore');
async function approveFacts(root, reviewId) {
  const review = await reviews.get(root, reviewId);
  await reviews.decide(root, reviewId, Object.fromEntries(review.fields.map((f) => [f.id, 0])));
  return reviews.finish(root, reviewId, true);
}
const identity = require('../src/main/store/entityIdentity');
const plans = require('../src/main/import/resourcePlan');
const offline = require('../src/main/store/offlineLog');
const { syncEntry } = require('../src/main/sync/offlineSync');
const enricher = require('../src/main/import/characterEnricher');
const { ImportSagaService } = require('../src/main/import/importSaga');
require('../src/main/ipc/novel').registerNovelIpc();
require('../src/main/ipc/import').registerImportIpc();
require('../src/main/ipc/offlineLog').registerOfflineLogIpc();
async function invoke(channel, payload) {
  const result = await handlers.get(`mana:${channel}`)({}, payload);
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
  return result.value;
}
function bounded(promise, label, timeoutMs = 2000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}
let total = 0;
async function test(name, fn) { await fn(); total++; console.log(`PASS ${name}`); }
async function write(file, content) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, content); }
async function stage(text = '甲推开门。'.repeat(30)) { const result = await staging.createStagingProject({ chapters: [{ title: '起点', content: text }], metadata: { title: '安全测试' } }); return { ...result, dir: path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', result.importId) }; }
(async () => {
  const novel = await novels.createNovel({ title: '隔离项目', dir: path.join(root, 'novel') });
  await test('full analysis snapshots preserve oversized paragraphs and emoji for extraction and verification', async () => {
    const source = '文'.repeat(100000) + '😀'.repeat(20) + '\n\n尾';
    const staged = await stage(source);
    analysisDocuments.length = 0;
    const started = await analyzer.startAnalyses(staged.dir);
    const result = await analyzer.finalizeAnalyses(staged.dir);
    assert.equal(result.reviewState, 'review');
    assert.equal(started.chunkMode, false);
    const snapshot = await fs.readFile(path.join(staged.dir, '.mana/analysis-source.txt'), 'utf8');
    assert.ok(snapshot.endsWith(source));
    // Style uses distributed samples. Each other domain extracts and independently verifies the full source.
    for (const task of started.taskIds.filter(id => id !== 'style')) {
      const documents = analysisDocuments.filter(doc => doc.task === task);
      assert.ok(documents.some(doc => !doc.verification), task + ' extraction');
      assert.ok(documents.some(doc => doc.verification), task + ' verification');
      assert.ok(documents.every(doc => doc.source === snapshot), task + ' source mismatch');
    }
  });
  await test('identity rejects traversal/symlinks/collisions and preserves special identities', async () => {
    assert.throws(() => data.normalizeCharacter({ id: '../../probe-target', name: '危险' }));
    await assert.rejects(data.readCharacter(novel.dir, '../../probe-target'));
    for (const id of ['a:b', 'a?b', '中文名', 'index']) await data.writeCharacter(novel.dir, { id, name: id });
    for (const id of ['a:b', 'a?b', '中文名', 'index']) assert.equal((await data.readCharacter(novel.dir, id)).id, id);
    await data.writeCharacter(novel.dir, { id: 'Alice', name: 'Alice' });
    await assert.rejects(data.writeCharacter(novel.dir, { id: 'alice', name: '另一个' }), /collides/);
    const outside = path.join(root, 'outside'); await fs.mkdir(outside);
    const linked = path.join(root, 'linked-novel'); await fs.mkdir(linked);
    await fs.symlink(outside, path.join(linked, 'characters'));
    await assert.rejects(data.writeCharacter(linked, { id: 'x', name: 'x' }), /symlink/);
    assert.notEqual(identity.entityFileName('a:b'), identity.entityFileName('a?b'));
    assert.deepEqual(identity.assignEntityIds([{ id: 'same', name: '一' }, { id: 'same', name: '二' }]).map((c) => c.id), ['same', 'same-2']);
  });
  await test('offline payload loading batches interleaved files without losing index semantics', async () => {
    const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs');
    const indexFile = path.join(dir, 'index.json');
    const previousIndex = await fs.readFile(indexFile, 'utf8').then((value) => value, (error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const file = (novelId, date) => path.join(dir, `${novelId}-${date}.jsonl`);
    const row = (id, marker) => JSON.stringify({ id, novelId: entries.find(e => e.id === id)?.novelId, schemaVersion: 2, persistence: 'local_committed', payload: { marker }, synced: true, receipt: 'disk-receipt' }) + '\n';
    const entries = [
      { id: 'load-a-first', novelId: 'offline-load-a', date: '2030-01-01', synced: false, receipt: 'index-receipt' },
      { id: 'load-b-only', novelId: 'offline-load-b', date: '2030-01-01', synced: false },
      { id: 'load-a-second-date', novelId: 'offline-load-a', date: '2030-01-02', synced: false },
      { id: 'load-a-last', novelId: 'offline-load-a', date: '2030-01-01', synced: false },
      { id: 'load-b-second-date', novelId: 'offline-load-b', date: '2030-01-02', synced: false },
    ];
    const files = {
      a1: file('offline-load-a', '2030-01-01'),
      a2: file('offline-load-a', '2030-01-02'),
      b1: file('offline-load-b', '2030-01-01'),
      b2: file('offline-load-b', '2030-01-02'),
    };
    const originalReadFile = fs.readFile;
    const reads = new Map();
    try {
      await write(indexFile, JSON.stringify({ entries }));
      await write(files.a1, row('load-a-first', 'first') + row('load-a-first', 'duplicate') + row('load-a-last', 'last') + '{bad after selected\n');
      await write(files.a2, row('load-a-second-date', 'a2') + '{bad after selected\n');
      await write(files.b1, row('load-b-only', 'b1') + '{bad after selected\n');
      await write(files.b2, row('load-b-second-date', 'b2') + '{bad after selected\n');
      fs.readFile = async (target, ...args) => {
        const name = String(target);
        if (name.startsWith(dir + path.sep) && name.endsWith('.jsonl')) reads.set(name, (reads.get(name) || 0) + 1);
        return originalReadFile(target, ...args);
      };

      const result = await offline.listUnsyncedEntries();
      assert.deepEqual(result.map((entry) => entry.id), entries.map((entry) => entry.id));
      assert.deepEqual(result.map((entry) => entry.payload.marker), ['first', 'b1', 'a2', 'last', 'b2']);
      assert.ok(result.every((entry) => entry.synced === false));
      assert.equal(result[0].receipt, 'index-receipt');
      assert.equal(result[1].receipt, undefined);
      for (const selectedFile of Object.values(files)) assert.equal(reads.get(selectedFile), 1);

      const missingFile = file('offline-load-b', '2030-01-03');
      await write(indexFile, JSON.stringify({ entries: [...entries, { id: 'load-missing', novelId: 'offline-load-b', date: '2030-01-03', synced: false }] }));
      await write(missingFile, row('unrelated', 'other'));
      await assert.rejects(offline.listUnsyncedEntries(), /离线记录载荷缺失 \(load-missing\)/);

      await write(indexFile, JSON.stringify({ entries }));
      await write(files.a1, '{bad before selected\n' + row('load-a-first', 'first') + row('load-a-last', 'last'));
      await assert.rejects(offline.listUnsyncedEntries(), /离线记录无法读取 \(load-a-first\)/);
    } finally {
      fs.readFile = originalReadFile;
      if (previousIndex === null) await fs.rm(indexFile, { force: true });
      else await write(indexFile, previousIndex);
    }
  });
  await test('offline single sync ignores other missing payloads and retries only its own entry', async () => {
    const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs');
    const indexFile = path.join(dir, 'index.json');
    const previousIndex = await fs.readFile(indexFile, 'utf8').then((value) => value, (error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const novelId = 'offline-sync-load';
    const file = (date) => path.join(dir, `${novelId}-${date}.jsonl`);
    const files = { other: file('2030-02-01'), target: file('2030-02-02'), own: file('2030-02-03') };
    const row = (id) => { const payload = { saved: true }; return JSON.stringify({ id, novelId, schemaVersion: 2, persistence: 'local_committed', payload, payloadHash: require('../src/main/store/resourceIdentity').contentHashExact(JSON.stringify(payload)), synced: false }) + '\n'; };
    const entries = [
      { id: 'sync-other-missing', novelId, date: '2030-02-01', synced: false },
      { id: 'sync-target', novelId, date: '2030-02-02', synced: false },
      { id: 'sync-own-missing', novelId, date: '2030-02-03', synced: false },
    ];
    const originalReadFile = fs.readFile;
    const reads = new Map();
    try {
      await write(indexFile, JSON.stringify({ entries }));
      await write(files.other, row('unrelated-other'));
      await write(files.target, row('sync-target') + '{bad after selected\n');
      await write(files.own, row('unrelated-own'));
      fs.readFile = async (target, ...args) => {
        const name = String(target);
        if (name.startsWith(dir + path.sep) && name.endsWith('.jsonl')) reads.set(name, (reads.get(name) || 0) + 1);
        return originalReadFile(target, ...args);
      };

      const receipt = await syncEntry(novelId, 'sync-target');
      assert.equal(receipt.status, 'already_saved_locally');
      assert.equal(reads.get(files.target), 1);
      assert.equal(reads.has(files.other), false);
      assert.equal(reads.has(files.own), false);

      await fs.rm(files.target);
      assert.deepEqual(await syncEntry(novelId, 'sync-target'), receipt);
      assert.equal(reads.get(files.target), 1);

      await assert.rejects(syncEntry(novelId, 'sync-own-missing'), /离线记录载荷缺失 \(sync-own-missing\)/);
      assert.equal(reads.get(files.own), 1);
      assert.equal(reads.has(files.other), false);
      await write(files.own, JSON.stringify({ id: 'sync-own-missing', payload: { summary: '旧版摘要' } }));
      await assert.rejects(syncEntry(novelId, 'sync-own-missing'), /旧离线记录/);
      await write(files.own, row('sync-own-missing'));
      const retryReceipt = await syncEntry(novelId, 'sync-own-missing');
      assert.equal(retryReceipt.status, 'already_saved_locally');
      assert.equal(retryReceipt.entryId, 'sync-own-missing');
      assert.equal(reads.get(files.own), 3);
      assert.equal(reads.has(files.other), false);
    } finally {
      fs.readFile = originalReadFile;
      if (previousIndex === null) await fs.rm(indexFile, { force: true });
      else await write(indexFile, previousIndex);
    }
  });
  await test('offline selection rejects mixed projects, ambiguous IDs and foreign receipts before replay', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'offline-identity') });
    const novelId = target.id;
    const { hash } = require('../src/main/codex-runtime/contracts');
    await data.writeStyleMemory(target.dir, '原文');
    const entry = await offline.appendEntry({ novelId, type: 'style',
      change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('原文'), content: '不能写入' } });
    const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs');
    const index = path.join(dir, 'index.json');
    const file = path.join(dir, novelId + '-' + entry.timestamp.slice(0, 10) + '.jsonl');
    const original = await fs.readFile(index, 'utf8');
    const row = JSON.parse(original).entries.find(item => item.id === entry.id);
    const save = (...entries) => write(index, JSON.stringify({ entries }));
    const sync = () => syncEntry(novelId, entry.id);
    const receipt = { novelId, entryId: entry.id, status: 'committed' };
    try {
      const before = offlineTransactions;
      for (const payload of [{ ...entry, novelId: 'other' }, { ...entry, novelId: undefined },
        { ...entry, novelId: 'other', persistence: 'local_committed' }]) {
        await write(file, JSON.stringify(payload));
        await assert.rejects(offline.listUnsyncedEntries(novelId), /another novel/);
        await assert.rejects(sync(), /another novel/);
        assert.equal(await fs.readFile(index, 'utf8'), original);
      }
      await save({ ...row, receipt });
      await assert.rejects(offline.markSynced([entry.id]), /another novel/);
      await write(file, JSON.stringify(entry));
      for (const foreign of ['unbound', { ...receipt, novelId: 'other' }, { ...receipt, entryId: 'different' }]) {
        await save({ ...row, receipt: foreign });
        await assert.rejects(sync(), /receipt/);
        await assert.rejects(offline.markSynced([entry.id]), /receipt/);
        await save({ ...row, synced: true, receipt: foreign });
        await assert.rejects(sync(), /receipt/);
      }
      const other = { ...row, novelId: 'other' };
      await save(row, other);
      await assert.rejects(sync(), /duplicate/);
      await assert.rejects(offline.listUnsyncedEntries(novelId), /duplicate/);
      await assert.rejects(offline.markSynced([entry.id]), /duplicate/);
      assert.equal(offlineTransactions, before);
      assert.equal(await data.readStyleMemory(target.dir), '原文');
      assert.deepEqual(await offline.discardUnsynced(novelId), { discarded: 1 });
      assert.deepEqual(JSON.parse(await fs.readFile(index, 'utf8')).entries, [other]);
      await save({ ...row, synced: true });
      assert.equal(await sync(), undefined);
      await save({ id: 'summary', date: row.date, synced: false });
      await write(path.join(dir, 'global-' + row.date + '.jsonl'), '{"id":"summary","payload":{"summary":"旧版"}}');
      assert.equal((await offline.listUnsyncedEntries())[0].payload.summary, '旧版');
      await assert.rejects(syncEntry(null, 'summary'), /bound novel/);
    } finally {
      await write(index, original);
      await offline.discardUnsynced(novelId);
    }
  });
  await test('offline groups handle inherited names and log paths reject invalid dates and symlinks', async () => {
    const previous = process.env.MANA_USER_DATA_ROOT;
    process.env.MANA_USER_DATA_ROOT = path.join(root, 'offline-paths');
    try {
      const novelId = 'group';
      const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs');
      const index = path.join(dir, 'index.json');
      const types = ['constructor', '__proto__', 'toString'];
      for (const type of types) await offline.appendEntry({ novelId, type });
      const groups = await invoke('offlineLog:listUnsyncedByType', { novelId });
      for (const type of types) assert.equal(groups[type][0].type, type);
      const original = await fs.readFile(index, 'utf8');
      const { entries } = JSON.parse(original);
      for (const date of ['2030-02-30', 'x/../../outside']) {
        await write(index, JSON.stringify({ entries: [{ ...entries[0], date }] }));
        await assert.rejects(offline.listUnsyncedEntries(novelId), /invalid offline log date/);
      }
      await write(index, original);
      const file = path.join(dir, novelId + '-' + entries[0].date + '.jsonl');
      const outside = path.join(root, 'other-log.jsonl');
      await fs.rename(file, outside);
      const bytes = await fs.readFile(outside, 'utf8');
      await fs.symlink(outside, file);
      await fs.mkdir(path.join(dir, 'folder.jsonl'));
      await assert.rejects(offline.listUnsyncedEntries(novelId), /symlink/);
      await assert.rejects(offline.appendEntry({ novelId }), /symlink/);
      assert.equal((await offline.getStorageStats()).totalBytes, Buffer.byteLength(original));
      assert.deepEqual(await offline.enforceQuota(1), { deleted: 0 });
      assert.equal(await fs.readFile(outside, 'utf8'), bytes);
      assert.equal((await fs.lstat(file)).isSymbolicLink(), true);
      await fs.rename(index, index + '.original');
      await fs.symlink(index + '.original', index);
      await assert.rejects(offline.listUnsyncedEntries(), /symlink/);
      assert.equal((await offline.getStorageStats()).totalBytes, 0);
    } finally {
      process.env.MANA_USER_DATA_ROOT = previous;
    }
  });
  await test('production offline IPC acknowledges saved content without replay; legacy/unsupported stay pending', async () => {
    await invoke('networkStatus:set', { status: 'offline' });
    const body = '正文'.repeat(1000), style = '文风'.repeat(1000);
    await invoke('novel:saveChapter', { id: novel.id, name: 'chapter-001.md', content: body, options: { createRevision: false } });
    await invoke('novel:writeStyleMemory', { id: novel.id, text: style });
    const entries = await offline.listUnsyncedEntries(novel.id);
    assert.equal(entries[0].payload.content, body); assert.equal(entries[1].payload.text, style);
    await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '用户后来编辑', {});
    for (const entry of entries) { const receipt = await invoke('offlineLog:syncEntry', { novelId: novel.id, entryId: entry.id }); assert.equal(receipt.status, 'already_saved_locally'); }
    assert.equal(await data.readChapter(novel.dir, 'chapter-001.md'), '用户后来编辑');
    assert.equal(await data.readStyleMemory(novel.dir), style);
    const bad = await offline.appendEntry({ novelId: novel.id, type: 'outline', action: 'replace', payload: {} });
    await assert.rejects(offline.confirmEntry(novel.id, bad.id,
      () => ({ novelId: 'other', entryId: bad.id })), /receipt does not match/);
    await assert.rejects(syncEntry(novel.id, bad.id), /unsupported/);
    await assert.rejects(offline.markSynced([bad.id]), /receipt/);
    await assert.rejects(syncEntry('other', bad.id), /another novel/);
    assert.ok((await offline.listUnsyncedEntries(novel.id)).some((e) => e.id === bad.id));
    const { hash } = require('../src/main/codex-runtime/contracts');
    const pending = await offline.appendEntry({ novelId: novel.id, type: 'style', action: 'update', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash(style), content: '待提交全文' } });
    const receipt = await syncEntry(novel.id, pending.id);
    assert.equal(receipt.status, 'committed'); assert.equal(await data.readStyleMemory(novel.dir), '待提交全文');
    await data.writeStyleMemory(novel.dir, '再次编辑');
    assert.deepEqual(await syncEntry(novel.id, pending.id), receipt);
    assert.equal(await data.readStyleMemory(novel.dir), '再次编辑');
    await invoke('networkStatus:set', { status: 'online' });
  });
  await test('offline sync writes its index only after the project transaction and retry preserves later edits', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'offline-index-lock-order') });
    const { hash } = require('../src/main/codex-runtime/contracts');
    await data.writeStyleMemory(target.dir, '事务前文风');
    const entry = await offline.appendEntry({ novelId: target.id, type: 'style', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('事务前文风'), content: '离线提交文风' } });
    offlineTransactions = 0;
    offlineIndexWrites = 0;
    offlineIndexWritesInProjectTransaction = 0;

    const receipt = await syncEntry(target.id, entry.id);
    assert.equal(receipt.status, 'committed');
    assert.equal(offlineTransactions, 1);
    assert.equal(offlineIndexWritesInProjectTransaction, 0);
    assert.equal(offlineProjectTransactionDepth, 0);
    assert.equal(offlineIndexWrites, 1);
    const index = JSON.parse(await fs.readFile(path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs', 'index.json'), 'utf8'));
    const indexed = index.entries.find((candidate) => candidate.id === entry.id);
    assert.equal(indexed.synced, true);
    assert.deepEqual(indexed.receipt, receipt);
    assert.equal(Object.hasOwn(indexed, 'expectedHash'), false);

    await data.writeStyleMemory(target.dir, '提交后的用户修改');
    assert.deepEqual(await syncEntry(target.id, entry.id), receipt);
    assert.equal(offlineIndexWrites, 1);
    assert.equal(await data.readStyleMemory(target.dir), '提交后的用户修改');
  });
  await test('a failed offline index write retries the durable receipt without replaying the edit', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'offline-index-retry') });
    const { hash } = require('../src/main/codex-runtime/contracts');
    await data.writeStyleMemory(target.dir, '原文');
    const entry = await offline.appendEntry({ novelId: target.id, type: 'style',
      change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('原文'), content: '离线修改' } });
    const sync = () => invoke('offlineLog:syncEntry', { novelId: target.id, entryId: entry.id });
    failOfflineIndexWrite = true;
    try {
      await assert.rejects(sync(), /fixture offline index write failed/);
    } finally {
      failOfflineIndexWrite = false;
    }
    assert.equal(await data.readStyleMemory(target.dir), '离线修改');
    assert.deepEqual((await offline.listUnsyncedEntries(target.id)).map(row => row.id), [entry.id]);
    await data.writeStyleMemory(target.dir, '用户后续修改');
    const [receipt, duplicate] = await Promise.all([sync(), sync()]);
    assert.deepEqual(duplicate, receipt);
    assert.equal(receipt.afterHash, hash('离线修改'));
    assert.equal(await data.readStyleMemory(target.dir), '用户后续修改');
    assert.deepEqual(await offline.listUnsyncedEntries(target.id), []);
  });
  await test('pending offline writes share the project transaction with normal saves and retain durable receipts', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'offline-shared') });
    const { hash } = require('../src/main/codex-runtime/contracts');
    await data.writeStyleMemory(target.dir, '旧文风');
    const entry = await offline.appendEntry({ novelId: target.id, type: 'style', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('旧文风'), content: '离线候选' } });
    let ready, release; const entered = new Promise((r) => { ready = r; }), pause = new Promise((r) => { release = r; });
    const originalOpen = fs.open; let once = true, userSaved = false;
    fs.open = async (file, ...args) => { if (once && String(file).includes('/style/.memory.md.tmp-')) { once = false; ready(); await pause; } return originalOpen(file, ...args); };
    const user = (async () => { await entered; await data.writeStyleMemory(target.dir, '用户新编辑'); userSaved = true; })();
    try {
      const committing = syncEntry(target.id, entry.id);
      await entered; await new Promise((r) => setTimeout(r, 30)); assert.equal(userSaved, false);
      release(); const receipt = await committing; await user;
      assert.equal(await data.readStyleMemory(target.dir), '用户新编辑');
      assert.deepEqual(await syncEntry(target.id, entry.id), receipt);
      assert.equal(await data.readStyleMemory(target.dir), '用户新编辑');
    } finally { release(); fs.open = originalOpen; }
    const { readResource } = require('../src/main/mcp/novelResources');
    await data.writeCharacter(target.dir, { id: 'offline-char', name: '离线角色' });
    const current = await readResource(target, 'character:offline-char');
    const deletion = await offline.appendEntry({ novelId: target.id, type: 'character', action: 'delete', change: { resourceRef: 'character:offline-char', mode: 'delete', baseHash: current.sourceHash } });
    await syncEntry(target.id, deletion.id); assert.equal(await data.readCharacter(target.dir, 'offline-char'), null);
  });
  await test('pending offline writes exclude directory moves and resolve the moved registration for later sync', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'offline-move-old') });
    const movedDir = path.join(root, 'offline-move-new');
    const { hash } = require('../src/main/codex-runtime/contracts');
    await data.writeStyleMemory(target.dir, '旧文风');
    const entry = await offline.appendEntry({ novelId: target.id, type: 'style', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('旧文风'), content: '离线候选' } });
    await fs.cp(target.dir, movedDir, { recursive: true });
    let ready, release; const entered = new Promise((r) => { ready = r; }), pause = new Promise((r) => { release = r; });
    const originalOpen = fs.open; let once = true;
    fs.open = async (file, ...args) => { if (once && String(file).includes('/style/.memory.md.tmp-')) { once = false; ready(); await pause; } return originalOpen(file, ...args); };
    let committing, moving;
    try {
      committing = syncEntry(target.id, entry.id);
      await bounded(entered, 'pending write entry');
      let moveSettled = false;
      moving = novels.importExistingNovel(movedDir).then((result) => { moveSettled = true; return result; });
      let timer;
      const moveState = await Promise.race([
        moving.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('blocked'), 50); }),
      ]).finally(() => clearTimeout(timer));
      assert.equal(moveState, 'blocked');
      assert.equal(moveSettled, false);
      assert.equal((await novels.getNovelById(target.id)).dir, target.dir);
      release();
      const receipt = await bounded(committing, 'pending write completion');
      assert.equal(receipt.status, 'committed');
      await bounded(moving, 'directory move completion');
      assert.equal((await novels.getNovelById(target.id)).dir, movedDir);
      assert.equal(await data.readStyleMemory(target.dir), '离线候选');
      assert.equal(await data.readStyleMemory(movedDir), '旧文风');
      assert.deepEqual(await syncEntry(target.id, entry.id), receipt);
      assert.equal(await data.readStyleMemory(movedDir), '旧文风');

      const movedEntry = await offline.appendEntry({ novelId: target.id, type: 'style', change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('旧文风'), content: '搬迁后提交' } });
      const movedReceipt = await syncEntry(target.id, movedEntry.id);
      assert.equal(movedReceipt.status, 'committed');
      assert.equal(await data.readStyleMemory(movedDir), '搬迁后提交');
      assert.equal(await data.readStyleMemory(target.dir), '离线候选');
      assert.deepEqual(await syncEntry(target.id, movedEntry.id), movedReceipt);
      assert.equal(await data.readStyleMemory(movedDir), '搬迁后提交');
    } finally {
      release();
      fs.open = originalOpen;
      await bounded(Promise.allSettled([committing, moving].filter(Boolean)), 'concurrent operation cleanup');
    }
  });
  await test('manual draft commits retain identity ownership across relocation and replay receipts idempotently', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'manual-draft-move-old') });
    const movedDir = path.join(root, 'manual-draft-move-new');
    await data.writeStyleMemory(target.dir, 'base');
    await fs.cp(target.dir, movedDir, { recursive: true });
    const makeDraft = (draftId, baseline, value) => ({
      novelId: target.id,
      dataType: 'style',
      draftId,
      revision: 0,
      baseline,
      value,
    });
    const commit = (draft) => invoke('novel:commitManualDraft', { id: target.id, draft });

    const originalDraft = makeDraft('original-before-move', 'base', '原作初稿');
    const originalReceipt = await commit(originalDraft);
    assert.equal(originalReceipt.committed, true);
    assert.equal(originalReceipt.snapshot, '原作初稿');
    await data.writeStyleMemory(target.dir, '原作后续修改');
    assert.deepEqual(await commit(originalDraft), originalReceipt);
    assert.equal(await data.readStyleMemory(target.dir), '原作后续修改');

    const entered = Promise.withResolvers();
    const pause = Promise.withResolvers();
    const bounded = (promise, label) => {
      let timer;
      return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), 2000); }),
      ]).finally(() => clearTimeout(timer));
    };
    const originalOpen = fs.open;
    let once = true;
    fs.open = async (file, ...args) => {
      if (once && String(file).includes('/style/.memory.md.tmp-')) {
        once = false;
        entered.resolve();
        await pause.promise;
      }
      return originalOpen(file, ...args);
    };
    let committing, moving;
    try {
      const pendingDraft = makeDraft('pending-during-move', '原作后续修改', '等待期间写入旧目录');
      committing = commit(pendingDraft);
      committing.catch(() => {});
      await bounded(entered.promise, 'pending manual draft write');
      moving = novels.importExistingNovel(movedDir);
      let timer;
      const moveState = await Promise.race([
        moving.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('blocked'), 50); }),
      ]).finally(() => clearTimeout(timer));
      assert.equal(moveState, 'blocked');
      assert.equal((await novels.getNovelById(target.id)).dir, target.dir);

      pause.resolve();
      const pendingReceipt = await bounded(committing, 'pending manual draft completion');
      assert.equal(pendingReceipt.committed, true);
      assert.equal(pendingReceipt.snapshot, '等待期间写入旧目录');
      await bounded(moving, 'manual draft directory move completion');
      assert.equal((await novels.getNovelById(target.id)).dir, movedDir);
      assert.equal(await data.readStyleMemory(target.dir), '等待期间写入旧目录');
      assert.equal(await data.readStyleMemory(movedDir), 'base');

      const currentDraft = makeDraft('after-move', 'base', '搬迁后的当前文风');
      const currentReceipt = await commit(currentDraft);
      assert.equal(currentReceipt.committed, true);
      assert.equal(await data.readStyleMemory(movedDir), '搬迁后的当前文风');
      assert.equal(await data.readStyleMemory(target.dir), '等待期间写入旧目录');

      await data.writeStyleMemory(movedDir, '搬迁后的作者修改');
      assert.deepEqual(await commit(currentDraft), currentReceipt);
      assert.equal(await data.readStyleMemory(movedDir), '搬迁后的作者修改');
      assert.equal(await data.readStyleMemory(target.dir), '等待期间写入旧目录');
    } finally {
      pause.resolve();
      fs.open = originalOpen;
      await bounded(Promise.allSettled([committing, moving].filter(Boolean)), 'manual draft concurrent operation cleanup');
    }
  });

  await test('desktop writes hold novel identity across directory moves and fail after deregistration', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'desktop-write-move-old') });
    const movedDir = path.join(root, 'desktop-write-move-new');
    await data.writeStyleMemory(target.dir, '旧文风');
    await fs.cp(target.dir, movedDir, { recursive: true });
    let ready, release;
    const entered = new Promise((resolve) => { ready = resolve; });
    const pause = new Promise((resolve) => { release = resolve; });
    const originalWriteStyleMemory = data.writeStyleMemory;
    data.writeStyleMemory = async (...args) => {
      ready();
      await pause;
      return originalWriteStyleMemory(...args);
    };
    let editing, moving;
    try {
      editing = invoke('novel:writeStyleMemory', { id: target.id, text: '迁移前一稿' });
      await bounded(entered, 'desktop write entry');
      let moveSettled = false;
      moving = novels.importExistingNovel(movedDir).then((result) => { moveSettled = true; return result; });
      let timer;
      const moveState = await Promise.race([
        moving.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('blocked'), 50); }),
      ]).finally(() => clearTimeout(timer));
      assert.equal(moveState, 'blocked');
      assert.equal(moveSettled, false);
      assert.equal((await novels.getNovelById(target.id)).dir, target.dir);
      release();
      await bounded(editing, 'desktop write completion');
      await bounded(moving, 'directory move completion');
      assert.equal((await novels.getNovelById(target.id)).dir, movedDir);
      assert.equal(await data.readStyleMemory(target.dir), '迁移前一稿');
      assert.equal(await data.readStyleMemory(movedDir), '旧文风');

      data.writeStyleMemory = originalWriteStyleMemory;
      await invoke('novel:writeStyleMemory', { id: target.id, text: '迁移后二稿' });
      assert.equal(await data.readStyleMemory(movedDir), '迁移后二稿');
      assert.equal(await data.readStyleMemory(target.dir), '迁移前一稿');

      await novels.removeFromRegistry(target.id);
      await assert.rejects(
        invoke('novel:writeStyleMemory', { id: target.id, text: '删除后不得写入' }),
        new RegExp(`novel not found: ${target.id}`)
      );
      assert.equal(await data.readStyleMemory(movedDir), '迁移后二稿');
    } finally {
      release();
      data.writeStyleMemory = originalWriteStyleMemory;
      await bounded(Promise.allSettled([editing, moving].filter(Boolean)), 'concurrent desktop write cleanup');
    }
  });
  await test('offline replay edits the existing master outline and only the identified timeline event', async () => {
    const novel = await novels.createNovel({ dir: path.join(root, 'offline-legacy') });
    const { readResource } = require('../src/main/mcp/novelResources');
    const replay = async (type, resourceRef, mode, content) => {
      const { sourceHash } = await readResource(novel, resourceRef);
      const entry = await invoke('offlineLog:appendEntry', {
        novelId: novel.id, type, change: { resourceRef, mode, baseHash: sourceHash, content },
      });
      const receipt = await invoke('offlineLog:syncEntry', { novelId: novel.id, entryId: entry.id });
      assert.equal(receipt.status, 'committed');
      return receipt;
    };
    const legacy = path.join(novel.dir, 'outlines/main.md');
    await write(legacy, '旧目录的总纲');
    await replay('outline', 'outline:master', 'replace', '作者的新总纲');

    const neighbor = { id: 'other', timestamp: '雨夜', event: '等候', notes: { source: '手稿' } };
    const target = { id: 42, title: '开门', event: '旧记录' };
    const events = path.join(novel.dir, 'timeline/events.jsonl');
    await write(events, [neighbor, target].map(value => JSON.stringify(value)).join('\n') + '\n');
    await replay('timeline', 'timeline:event:42', 'replace', { ...target, description: '提交的变化' });
    const replaced = await data.listTimeline(novel.dir);
    await replay('timeline', 'timeline:event:42', 'delete');
    const remaining = await data.listTimeline(novel.dir);
    assert.deepEqual({
      legacy: await fs.readFile(legacy, 'utf8'),
      canonicalExists: await fs.access(path.join(novel.dir, 'outlines/outline.md')).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      }),
      updated: replaced[1].description,
      untouched: replaced[0],
      remaining,
    }, { legacy: '作者的新总纲', canonicalExists: false, updated: '提交的变化', untouched: neighbor, remaining: [neighbor] });
    // An unnamed row is still part of the legacy timeline. A literal string ID
    // such as "undefined" is a different, individually addressable event.
    const unnamed = [{ title: '未编号' }, { id: null, title: '未分配' }];
    const named = ['undefined', 'null'].map(id => ({ id, title: '已编号' }));
    await write(events, [...unnamed, ...named].map(row => JSON.stringify(row)).join('\n') + '\n');
    for (const event of named) {
      const ref = 'timeline:event:' + event.id;
      assert.deepEqual(JSON.parse((await readResource(novel, ref)).content), event);
      await replay('timeline', ref, 'delete');
      await assert.rejects(readResource(novel, ref), { code: 'context_incomplete' });
    }
    assert.deepEqual(await data.listTimeline(novel.dir), unnamed);
  });
  await test('character-only extraction selects characters by id after catalog reorder', async () => {
    const analysisTasks = require('../src/domain/importAnalysisTasks.json');
    const analysisJobs = require('../src/main/import/analysisJobs');
    const nativeAnalysis = require('../src/main/import/nativeAnalysis');
    const originalTasks = analysisTasks.slice();
    const originalAnalyze = nativeAnalysis.analyze;
    const sentinel = new Error('character extraction task observed');
    let observedTaskId;
    try {
      analysisTasks.splice(0, analysisTasks.length, ...originalTasks.filter(task => task.id === 'style'), ...originalTasks.filter(task => task.id !== 'style'));
      assert.equal(analysisTasks[0].id, 'style');
      nativeAnalysis.analyze = async ({ task }) => {
        observedTaskId = task.id;
        throw sentinel;
      };
      await assert.rejects(analysisJobs.extractCharacters('正文'.repeat(30)), error => error === sentinel);
      assert.equal(observedTaskId, 'characters');
    } finally {
      nativeAnalysis.analyze = originalAnalyze;
      analysisTasks.splice(0, analysisTasks.length, ...originalTasks);
    }
  });
  await test('regeneration failure/empty/invalid retains cards, index and memory; approval binds version', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'regenerate'), title: '重建' });
    await data.writeCharacter(target.dir, { id: 'old', name: '甲', personality: '原值' });
    await data.writeCharacter(target.dir, { id: 'other', name: '旧乙' });
    const memory = path.join(target.dir, 'characters', 'old.memory.json'); await write(memory, '{"characterId":"old","kept":true}');
    const before = await fs.readFile(path.join(target.dir, '.mana', 'characters-index.json'), 'utf8');
    for (const extract of [async () => { throw new Error('model failed'); }, async () => [], async () => [{ id: '../../x', name: '坏' }]]) await assert.rejects(updates.prepareRegeneration(target.dir, extract, '文本'));
    assert.equal((await data.listCharacters(target.dir)).length, 2);
    assert.equal(await fs.readFile(path.join(target.dir, '.mana', 'characters-index.json'), 'utf8'), before);
    const review = await updates.prepareRegeneration(target.dir, async () => [{ id: 'model', name: '甲' }, { id: 'dup', name: '丙' }, { id: 'dup', name: '丁' }], '文本');
    assert.equal((await data.listCharacters(target.dir)).length, 2, 'prepare never writes official cards');
    await data.writeCharacter(target.dir, { id: 'old', name: '甲', personality: '用户新编辑' });
    await assert.rejects(updates.commitRegeneration(target.dir, review.reviewId, true), /审阅后资源已变化/);
    assert.equal((await data.readCharacter(target.dir, 'old')).personality, '用户新编辑');
    const retained = await updates.prepareRegeneration(target.dir, async (_text, context) => {
      assert.equal(context.existingCharacters.find(c => c.id === 'old').personality, '用户新编辑');
      return [{id:'old',name:'甲',personality:''}];
    }, '文本');
    await updates.commitRegeneration(target.dir, retained.reviewId, true);
    assert.equal((await data.readCharacter(target.dir, 'old')).personality, '用户新编辑', 'unproposed empty fields retain saved facts');
    const rejected = await updates.prepareRegeneration(target.dir, async () => [{ id: 'model', name: '甲' }], '文本');
    await updates.commitRegeneration(target.dir, rejected.reviewId, false);
    await assert.rejects(updates.commitRegeneration(target.dir, rejected.reviewId, true), /cancelled/);
    const approved = await updates.prepareRegeneration(target.dir, async () => [{ id: 'model', name: '甲' }, { id: 'dup', name: '丙' }, { id: 'dup', name: '丁' }], '文本');
    const result = await updates.commitRegeneration(target.dir, approved.reviewId, true);
    assert.equal(result.characters, 3); assert.ok(result.receipt.resources.length >= 3);
    assert.equal((await data.readCharacter(target.dir, 'old')).name, '甲');
    assert.ok((await fs.readFile(memory, 'utf8')).includes('kept'));
    assert.equal((await data.readCharacterIndex(target.dir)).characters.length, 5);
    assert.equal((await data.readCharacter(target.dir, 'old')).personality, '用户新编辑');
    assert.equal((await data.readCharacter(target.dir, 'other')).name, '旧乙');
    assert.equal((await data.readCharacter(target.dir, 'model')).name, '甲');
    assert.deepEqual((await updates.commitRegeneration(target.dir, approved.reviewId, true)).receipt, result.receipt);
  });
  await test('regeneration IPC rejects a model result after same-ID rebinding and retries at the new location', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'regenerate-move-old'), title: '迁移重建' });
    const movedDir = path.join(root, 'regenerate-move-new');
    await data.writeChapterWithMeta(target.dir, 'chapter-001.md', '甲推开门。'.repeat(30), {});
    await data.writeCharacter(target.dir, { id: 'hero', name: '角色', personality: '原值' });
    const before = await data.listCharacters(target.dir);
    await fs.cp(target.dir, movedDir, { recursive: true });
    const gate = holdModel('characters');
    let task;
    try {
      task = handlers.get('mana:novel:regenerateCharacters')({}, { id: target.id, confirmed: true });
      await bounded(gate.entered, 'regeneration model entry', 10000);
      await bounded(novels.importExistingNovel(movedDir), 'regeneration directory rebind', 10000);
      assert.equal((await novels.getNovelById(target.id)).dir, movedDir);
      gate.release();
      const reply = await bounded(task, 'regeneration task completion', 10000); task = null;
      assert.equal(reply.ok, false);
      assert.match(reply.error, /角色重建期间项目位置已变化，请重新打开后重建/);
      assert.deepEqual(await reviews.list(target.dir), []);
      assert.deepEqual(await reviews.list(movedDir), []);
      assert.deepEqual(await data.listCharacters(target.dir), before);
      assert.deepEqual(await data.listCharacters(movedDir), before);

      modelGate = null;
      const retried = await bounded(invoke('novel:regenerateCharacters', { id: target.id, confirmed: true }), 'regeneration retry', 10000);
      assert.ok(retried.reviewId);
      const review = await invoke('novel:getReview', { id: target.id, reviewId: retried.reviewId });
      assert.equal(review.kind, 'regeneration');
      assert.equal(review.root, movedDir);
      assert.deepEqual(await reviews.list(target.dir), []);
      assert.deepEqual(await data.listCharacters(target.dir), before);
      assert.deepEqual(await data.listCharacters(movedDir), before);
    } finally {
      modelGate = null;
      gate.release();
      await bounded(task, 'regeneration task cleanup', 10000);
    }
  });
  await test('enrichment IPC rejects a model result after same-ID rebinding and retries at the new location', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'enrich-move-old'), title: '迁移补全' });
    const movedDir = path.join(root, 'enrich-move-new');
    await data.writeCharacter(target.dir, { id: 'hero', name: '正确角色', sourceWork: '测试原作', isOriginal: false });
    const before = await data.listCharacters(target.dir);
    await fs.cp(target.dir, movedDir, { recursive: true });
    const gate = holdModel('web');
    let task;
    try {
      task = handlers.get('mana:novel:enrichCharacters')({}, { id: target.id, fanworkName: '测试原作', characterIds: ['hero'] });
      await bounded(gate.entered, 'enrichment model entry', 10000);
      await bounded(novels.importExistingNovel(movedDir), 'enrichment directory rebind', 10000);
      assert.equal((await novels.getNovelById(target.id)).dir, movedDir);
      gate.release();
      const reply = await bounded(task, 'enrichment task completion', 10000); task = null;
      assert.equal(reply.ok, false);
      assert.match(reply.error, /角色补全期间项目位置已变化，请重新打开后补全/);
      assert.deepEqual(await reviews.list(target.dir), []);
      assert.deepEqual(await reviews.list(movedDir), []);
      assert.deepEqual(await data.listCharacters(target.dir), before);
      assert.deepEqual(await data.listCharacters(movedDir), before);

      modelGate = null;
      const retried = await bounded(invoke('novel:enrichCharacters', { id: target.id, fanworkName: '测试原作', characterIds: ['hero'] }), 'enrichment retry', 10000);
      assert.ok(retried.reviewId);
      const review = await invoke('novel:getReview', { id: target.id, reviewId: retried.reviewId });
      assert.equal(review.kind, 'enrichment');
      assert.equal(review.root, movedDir);
      assert.deepEqual(await reviews.list(target.dir), []);
      assert.deepEqual(await data.listCharacters(target.dir), before);
      assert.deepEqual(await data.listCharacters(movedDir), before);
    } finally {
      modelGate = null;
      gate.release();
      await bounded(task, 'enrichment task cleanup', 10000);
    }
  });
  await test('analysis entry bounds domain concurrency, supplies complete source files and preserves world/identities through promotion', async () => {
    mode = 'complete'; peak = 0;
    const staged = await stage('甲推开门。'.repeat(18000));
    await analyzer.startAnalyses(staged.dir); const result = await analyzer.finalizeAnalyses(staged.dir);
    assert.equal(result.reviewState, 'review');
    assert.equal((await data.listCharacters(staged.dir)).length, 0, 'candidate facts cannot be official before review');
    await assert.rejects(reviews.finish(staged.dir, result.reviewId, true), { code: 'unresolved_facts' });
    await approveFacts(staged.dir, result.reviewId);
    assert.ok(peak <= 3); assert.ok(contextObserved);
    const cards = await data.listCharacters(staged.dir); assert.equal(cards.length, 2); assert.equal(new Set(cards.map((c) => c.id)).size, 2);
    const checkedReview = await reviews.get(staged.dir, result.reviewId);
    const checkedSource = checkedReview.fields.flatMap(field => field.candidates.flatMap(candidate => candidate.sources || [])).find(source => source.sourceFile);
    assert.match(checkedSource.sourceFile, /^\.mana\/analysis-sources\/[a-f0-9]{64}\.txt$/);
    const sourceBytes = await fs.readFile(path.join(staged.dir, checkedSource.sourceFile), 'utf8');
    assert.equal(path.basename(checkedSource.sourceFile, '.txt'), require('../src/main/store/resourceIdentity').contentHashExact(sourceBytes));
    const world = await data.readWorld(staged.dir); for (const word of ['纪元十年', '河谷', '城邦', '不可飞行']) assert.ok(world.lore.includes(word));
    const meta = await data.readWorldMeta(staged.dir); assert.equal(meta.isFanwork, true); assert.deepEqual(meta.referencedWorks, ['测试原作']);
    const promoted = await staging.promoteToNovel(staged.importId, { dir: path.join(root, 'promoted') });
    assert.equal(await data.readOutlineMaster(promoted.dir), outputs.outline);
    assert.equal((await require('../src/main/mcp/novelResources').readResource(promoted, 'outline:master')).content, outputs.outline);
    await assert.rejects(fs.access(path.join(promoted.dir, 'outlines/main.md')), { code: 'ENOENT' });
    assert.deepEqual(await data.readWorld(promoted.dir), world); assert.deepEqual(await data.readWorldMeta(promoted.dir), meta);
    assert.equal(await fs.readFile(path.join(promoted.dir, checkedSource.sourceFile), 'utf8'), sourceBytes);
    const manifest = JSON.parse(await fs.readFile(path.join(promoted.dir, '.mana', 'import-manifest.json'), 'utf8'));
    assert.ok(manifest.resources.some((item) => item.path === 'world/meta.json'));
  });
  await test('long source hints are not truncated; checkpoint identity and reviewed source versions include them', async () => {
    const staged = await stage();
    const hints = path.join(staged.dir, 'sources/analysis-hints.md');
    await write(hints, '原始设定。'.repeat(9000) + '旧线索末尾');
    await analyzer.startAnalyses(staged.dir);
    const progressFile = path.join(staged.dir, '.mana/analysis-progress.json');
    const deadline = Date.now() + 10000;
    while (true) {
      const checkpoint = await fs.readFile(progressFile, 'utf8').then(JSON.parse, () => null);
      if (Object.keys(checkpoint?.domains || {}).length === 6) break;
      if (Date.now() > deadline) throw new Error('initial source checkpoint missing');
      await new Promise((r) => setTimeout(r, 10));
    }
    capturedRequests = [];
    await write(hints, '原始设定。'.repeat(9000) + '新线索末尾');
    await analyzer.startAnalyses(staged.dir);
    const result = await analyzer.finalizeAnalyses(staged.dir);
    assert.ok(capturedSources.some((text) => text.includes('新线索末尾')), 'changed hints must invalidate completed domain results');
    assert.ok(capturedRequests.every((text) => text.length <= 60000));
    assert.ok((await fs.readFile(path.join(staged.dir, '.mana/analysis-source.txt'), 'utf8')).includes('新线索末尾'));
    await write(hints, '审阅期间再次编辑');
    const review = await reviews.get(staged.dir, result.reviewId);
    await reviews.decide(staged.dir, review.id, Object.fromEntries(review.fields.map((f) => [f.id, 0])));
    await assert.rejects(reviews.finish(staged.dir, review.id, true), { code: 'stale_import_review' });
    assert.equal((await data.listCharacters(staged.dir)).length, 0);
  });
  await test('only outline and style success still requires independent content decisions and preserves source evidence', async () => {
    const staged = await stage('作者限定：未知身份不能确定。\n完整来源结尾必须保留。');
    await write(path.join(staged.dir, 'outlines/outline.md'), '作者原总纲\n');
    mode = 'markdown-only';
    try {
      await analyzer.startAnalyses(staged.dir);
      const result = await analyzer.finalizeAnalyses(staged.dir);
      assert.equal(result.reviewState, 'review');
      const review = await reviews.get(staged.dir, result.reviewId);
      assert.deepEqual(review.fields.map(f => f.label), ['大纲', '文风']);
      for (const field of review.fields) assert.ok(field.candidates[0].sources[0].citations.some(c => c.quoteExists && c.sourceStart >= 0));
      assert.equal(await fs.readFile(path.join(staged.dir, 'outlines/outline.md'), 'utf8'), '作者原总纲\n');
      await assert.rejects(reviews.finish(staged.dir, review.id, true), { code: 'unresolved_facts' });
      await reviews.decide(staged.dir, review.id, { 'outlines/outline.md:content': 'reject', 'style/memory.md:content': 0 });
      await reviews.finish(staged.dir, review.id, true);
      assert.equal(await fs.readFile(path.join(staged.dir, 'outlines/outline.md'), 'utf8'), '作者原总纲\n');
      const rawStyle=await data.readStyleMemory(staged.dir),profile=require('../src/main/import/styleProfile').readProfile(rawStyle);assert.equal(profile.body,outputs.style);assert.equal(profile.status,'supported');assert.equal(rawStyle,review.fields.find(f=>f.label==='文风').candidates[0].value);
    } finally { mode = 'complete'; }
  });
  await test('all failure never writes empty success; truncated JSON stays partial and keeps original domain', async () => {
    const staged = await stage('长'.repeat(100000));
    await write(path.join(staged.dir, 'world/lore.md'), '旧世界');
    mode = 'failed'; await analyzer.startAnalyses(staged.dir); await assert.rejects(analyzer.finalizeAnalyses(staged.dir), /全部失败/);
    assert.equal((await data.readWorld(staged.dir)).lore, '旧世界');
    mode = 'truncated'; await analyzer.startAnalyses(staged.dir); const partial = await analyzer.finalizeAnalyses(staged.dir);
    assert.equal(partial.status, 'partial'); assert.equal(partial.domains.find((d) => d.taskId === 'characters').status, 'failed');
    const recovery = JSON.parse(await fs.readFile(path.join(staged.dir, partial.recoveryFile), 'utf8'));
    assert.ok(recovery.results.some((r) => r.taskId === 'characters' && r.status === 'failed'));
    const progress = JSON.parse(await fs.readFile(path.join(staged.dir,'.mana/analysis-progress.json'),'utf8'));
    assert.ok(progress.rounds.characters.some(r=>r.text.includes('可恢复')));
    assert.equal((await data.listCharacters(staged.dir)).length, 0);
    mode = 'complete';
  });
  await test('merge complete plan survives restart, rejects stale review, records each actual resource and idempotent receipt', async () => {
    const staged = await stage();
    await write(path.join(staged.dir, 'characters/new.json'), JSON.stringify({ id: 'new', name: '新人' }));
    await write(path.join(staged.dir, 'world/lore.md'), '导入世界');
    await write(path.join(staged.dir, 'world/places.json'), JSON.stringify({ places: [{ name: '河谷', description: '新地点描述', detail: 1 }, { name: '新城', description: '新增' }] }));
    await write(path.join(staged.dir, 'factions/alliance.json'), JSON.stringify({ id: 'alliance', name: '同盟' }));
    await write(path.join(staged.dir, 'timeline/events.jsonl'), '{"id":"one","event":"抵达"}\n');
    await write(path.join(staged.dir, 'outlines/main.md'), '导入总纲');
    await write(path.join(staged.dir, 'outlines/outline.md'), '规范导入总纲');
    await write(path.join(staged.dir, 'outlines/volume-001/section-001/chapter-001.md'), '分层章纲');
    await write(path.join(staged.dir, 'style/memory.md'), '导入文风');
    const target = await novels.createNovel({ dir: path.join(root, 'merge-target'), title: '合并目标' });
    await write(path.join(target.dir, 'outlines/main.md'), '仅旧路径目标总纲');
    await data.writeWorld(target.dir, { lore: '旧世界', places: [{ name: '河谷', description: '旧描述' }] });
    await data.writeStyleMemory(target.dir, '用户文风');
    let merge = require('../src/main/import/mergeEngine');
    const created = await merge.createMergeSession(staged.dir, target.id, target.dir);
    assert.equal(created.items.filter(item => item.outlineMaster).length, 1);
    assert.equal(created.items.find(item => item.outlineMaster).relative, 'outlines/main.md');
    assert.equal(created.items.find(item => item.outlineMaster).leftContent, '规范导入总纲');
    assert.ok(created.items.some((item) => item.type === 'character')); assert.ok(created.items.some((item) => item.relative === 'world/places.json'));
    assert.ok(created.items.some((item) => item.relative === 'chapters/chapter-001.md'));
    for (const item of created.items) await merge.resolveConflict(created.sessionId, item.id, item.relative === 'style/memory.md' ? 'right' : 'left', { userNote: '取舍保留' });
    delete require.cache[require.resolve('../src/main/import/mergeEngine')]; merge = require('../src/main/import/mergeEngine');
    assert.ok((await merge.getMergeSession(created.sessionId)).items.every((item) => item.userNote === '取舍保留'));
    const restarted = spawnSync(process.execPath, ['-e', `(async()=>{ const merge = require('./src/main/import/mergeEngine'); const session = await merge.getMergeSession(${JSON.stringify(created.sessionId)}); if (!session || session.items.some((item) => item.userNote !== '取舍保留')) process.exit(1); console.log('durable-session-restored'); })().catch(e=>{console.error(e);process.exitCode=2});`], { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8' });
    assert.equal(restarted.status, 0, restarted.stderr); assert.ok(restarted.stdout.includes('durable-session-restored'));
    assert.equal((await merge.createMergeSession(staged.dir, target.id, target.dir)).sessionId, created.sessionId);
    await data.writeWorld(target.dir, { lore: '审阅期间用户新编辑' });
    await assert.rejects(merge.finalizeMerge(created.sessionId), (error) => error.code === 'stale_import_review');
    assert.equal(await data.readCharacter(target.dir, 'new'), null);
    assert.equal((await data.readWorld(target.dir)).lore, '审阅期间用户新编辑');
    const fresh = await merge.getMergeSession(created.sessionId); const pending = fresh.items.find((item) => item.status === 'pending');
    assert.equal(pending.rightContent, '审阅期间用户新编辑');
    await merge.resolveConflict(created.sessionId, pending.id, 'right');
    const concurrent = await Promise.all([merge.finalizeMerge(created.sessionId), merge.finalizeMerge(created.sessionId)]);
    const receipt = concurrent[0]; assert.deepEqual(concurrent[1], receipt);
    assert.ok(receipt.written >= 5); assert.equal(receipt.novelId, target.id);
    assert.equal((await data.readCharacter(target.dir, 'new')).name, '新人');
    assert.equal((await data.readWorld(target.dir)).places.find((p) => p.name === '河谷').description, '新地点描述');
    assert.equal(await data.readOutlineMaster(target.dir), '规范导入总纲');
    assert.equal(await fs.readFile(path.join(target.dir, 'outlines/main.md'), 'utf8'), '规范导入总纲');
    await assert.rejects(fs.access(path.join(target.dir, 'outlines/outline.md')), { code: 'ENOENT' });
    assert.equal(await data.readOutlineChapter(target.dir, 1, 1, 1), '分层章纲');
    assert.equal(await data.readStyleMemory(target.dir), '用户文风');
    assert.ok((await data.readChapter(target.dir, 'chapter-001.md')).includes('甲推开门'));
    assert.equal(JSON.parse(await fs.readFile(path.join(target.dir, 'factions/alliance.json'), 'utf8')).name, '同盟');
    assert.equal((await data.listTimeline(target.dir)).length, 1);
    assert.deepEqual(await merge.finalizeMerge(created.sessionId), receipt);
  });
  await test('merge requires a new explicit review when master authority changes from legacy to canonical', async () => {
    const staged = await stage();
    await write(path.join(staged.dir, 'outlines/outline.md'), '已审阅导入总纲');
    const target = await novels.createNovel({ dir: path.join(root, 'merge-master-switch'), title: '总纲入口切换' });
    await write(path.join(target.dir, 'outlines/main.md'), '旧入口原文');
    const merge = require('../src/main/import/mergeEngine');
    const created = await merge.createMergeSession(staged.dir, target.id, target.dir);
    for (const item of created.items) await merge.resolveConflict(created.sessionId, item.id, 'left');
    await write(path.join(target.dir, 'outlines/outline.md'), '作者新增规范入口');
    await assert.rejects(merge.finalizeMerge(created.sessionId), { code: 'stale_import_review' });
    const pending = (await merge.getMergeSession(created.sessionId)).items.find(item => item.outlineMaster);
    assert.equal(pending.status, 'pending'); assert.equal(pending.relative, 'outlines/outline.md');
    assert.equal(pending.rightContent, '作者新增规范入口');
    assert.equal(await fs.readFile(path.join(target.dir, 'outlines/main.md'), 'utf8'), '旧入口原文');
    await merge.resolveConflict(created.sessionId, pending.id, 'left');
    await merge.finalizeMerge(created.sessionId);
    assert.equal(await data.readOutlineMaster(target.dir), '已审阅导入总纲');
    assert.equal(await fs.readFile(path.join(target.dir, 'outlines/main.md'), 'utf8'), '旧入口原文');
  });
  await test('committed storage receipt survives a failed UI checkpoint and never replays over later edits', async () => {
    const folder = path.join(root, 'partial-plan'); await fs.mkdir(folder);
    await write(path.join(folder, 'a.txt'), 'a'); await write(path.join(folder, 'b.txt'), 'b');
    const plan = { id: 'partial', state: 'prepared', changes: [{ ...await plans.snapshot(folder, 'a.txt'), after: 'new-a' }, { ...await plans.snapshot(folder, 'b.txt'), after: 'new-b' }] };
    await assert.rejects(plans.commitPlan(folder, plan, () => { throw new Error('interrupted checkpoint'); }), /interrupted/);
    assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'new-a');
    assert.equal(await fs.readFile(path.join(folder, 'b.txt'), 'utf8'), 'new-b');
    await write(path.join(folder, 'a.txt'), 'external');
    assert.equal((await plans.commitPlan(folder, plan, async () => {})).written, 2);
    assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'external');
  });
  await test('real enrichment entry executes helpers, isolates failures, validates identity and supports cancellation', async () => {
    const initialCalls = searchCalls;
    const cards = [{ id: 'good', name: '正确角色', sourceWork: '测试原作', isOriginal: false }, { id: 'bad', name: '失败者', sourceWork: '测试原作', isOriginal: false }];
    const results = await enricher.enrichCharacters(cards, { isFanwork: true, referencedWorks: ['测试原作'] });
    assert.equal(results[0]._enrichmentStatus, 'partial'); assert.equal(results[1]._enrichmentStatus, 'failed'); assert.ok(searchCalls > initialCalls);
    const mixedTarget = await novels.createNovel({ dir: path.join(root, 'mixed-enrichment') });
    for (const card of cards) await data.writeCharacter(mixedTarget.dir, card);
    const preparedMixed = await updates.saveEnrichment(mixedTarget.dir, await data.listCharacters(mixedTarget.dir), results);
    assert.equal(preparedMixed.written, 0); assert.equal(preparedMixed.failures.length, 1); assert.equal(preparedMixed.failures[0].characterId, 'bad'); assert.ok(preparedMixed.reviewId);
    const override = await enricher.enrichCharacters([cards[0]], null, 'zh-CN', { fanworkNameOverride: '测试原作' }); assert.equal(override[0]._enrichmentStatus, 'partial');
    assert.equal(enricher._validateWebInfo,undefined,'legacy field identity gate removed');
    const invalid=require('./fixtures/native-web-candidate').candidate({name:'甲'},{hairColor:{value:'红发',quotes:['不存在的引文']}},'原文只有蓝发');
    assert.equal(invalid.hairColor,undefined);assert.equal(invalid._proposedFacts.hairColor[0].sources[0].quoteExists,false);
    const controller = new AbortController(); const cancelled = enricher.enrichCharacters(cards, null, 'zh-CN', { fanworkNameOverride: '测试原作', abortSignal: controller.signal }); controller.abort(new DOMException('cancelled', 'AbortError'));
    await assert.rejects(cancelled, /cancelled/);
  });
  await test('legacy dotted novel IDs can start enrichment and append to their existing run log', async () => {
    const id = 'legacy..book';
    const dir = path.join(root, 'legacy-log-book');
    await write(path.join(dir, 'novel.json'), JSON.stringify({ id, title: '旧项目' }));
    assert.equal((await novels.importExistingNovel(dir)).id, id);
    await data.writeCharacter(dir, { id: 'good', name: '正确角色', sourceWork: '测试原作', isOriginal: false });
    const runId = `enrich-${id}-1760000000000`;
    const logPath = path.join(require('../src/main/store/paths').paths().logs, `${runId}.jsonl`);
    const oldLine = JSON.stringify({ runId, kind: 'running', data: { label: '旧记录' } }) + '\n';
    await write(logPath, oldLine);

    const result = await invoke('novel:enrichCharacters', { id, characterIds: ['good'], runId });
    assert.equal(result.runId, runId);
    assert.ok(result.reviewId);
    assert.equal((await reviews.get(dir, result.reviewId)).runId, runId);
    const log = await fs.readFile(logPath, 'utf8');
    assert.ok(log.startsWith(oldLine));
    const entries = log.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(entries.every(entry => entry.runId === runId));
    assert.equal(entries.at(-1).kind, 'complete');
  });
  await test('native dynamic reading covers the full page tail in bounded prompts and retains unconfirmed provenance', async () => {
    mode = 'long-web'; capturedRequests = [];
    const result = await enricher.enrichCharacters([{ id: 'tail', name: '正确角色', sourceWork: '测试原作', isOriginal: false }], null, 'zh-CN', { fanworkNameOverride: '测试原作' });
    assert.ok(result[0]._proposedFacts?.background?.some((p) => p.value === '末页背景原文'));
    assert.ok(capturedSources.some((text) => text.includes('末页背景原文')));
    assert.ok(capturedRequests.every((text) => text.length + 6 <= 60000));
    mode = 'complete';
  });
  await test('enrichment three-way save preserves concurrent user edits, new fields, deletions and task ownership', async () => {
    const target = await novels.createNovel({ dir: path.join(root, 'enrichment-target') });
    await data.writeCharacter(target.dir, { id: 'a', name: '甲', appearance: '原值', background: '' });
    const initial = await data.listCharacters(target.dir);
    await data.writeCharacter(target.dir, { ...initial[0], appearance: '用户期间新编辑', note: '新增用户字段' });
    const receipt = await updates.saveEnrichment(target.dir, initial, [{ ...initial[0], appearance: '网络值', background: '网络背景', _enrichmentStatus: 'success' }], { runId: 'task-a' });
    assert.equal(receipt.written, 0);
    assert.equal((await data.readCharacter(target.dir, 'a')).background, '');
    await approveFacts(target.dir, receipt.reviewId);
    const saved = await data.readCharacter(target.dir, 'a');
    assert.equal(saved.appearance, '用户期间新编辑'); assert.equal(saved.note, '新增用户字段'); assert.equal(saved.background, '网络背景'); assert.equal(saved._enrichmentRunId, 'task-a'); assert.ok(receipt.conflicts.length);
    await data.deleteCharacter(target.dir, 'a');
    const deleted = await updates.saveEnrichment(target.dir, initial, [{ ...initial[0], _enrichmentStatus: 'success' }], { runId: 'task-b' });
    assert.equal(deleted.written, 0); assert.equal(deleted.failures.length, 1); assert.equal(await data.readCharacter(target.dir, 'a'), null);
  });
  await test('Saga records partial analysis, binds compatibility merge and completed retry never re-promotes', async () => {
    const service = new ImportSagaService(); mode = 'partial';
    let run = await service.start({ parsed: { chapters: [{ title: '甲', content: '甲推开门。'.repeat(30) }] } });
    run = await service.resume(run.runId); run = await service.resume(run.runId); assert.equal(run.state, 'review'); assert.equal(run.analysisResult.status, 'partial');
    const stagedRoot = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', run.importId);
    const oldReview = (await reviews.list(stagedRoot))[0];
    mode = 'complete';
    const retryStart = await handlers.get('mana:import:analyze')(null, { importId: run.importId, retry: true });
    assert.equal(retryStart.ok, true); assert.equal(retryStart.value.importRun.state, 'analyzing');
    run = await service.resume(run.runId);
    assert.ok(run.analysisResult.domains.every(domain => domain.status === 'complete'));
    assert.equal((await reviews.get(stagedRoot, oldReview.id)).state, 'superseded');
    assert.equal((await reviews.list(stagedRoot)).length, 1);
    await assert.rejects(reviews.decide(stagedRoot, oldReview.id, {}), /closed/);
    const target = await novels.createNovel({ dir: path.join(root, 'saga-merge') });
    await assert.rejects(service.createMerge(run.runId, target.id), { code: 'unresolved_facts' });
    for (const review of await reviews.list(path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', run.importId))) await approveFacts(review.root, review.id);
    const session = await service.createMerge(run.runId, target.id);
    const merge = require('../src/main/import/mergeEngine');
    for (const item of session.items) await merge.resolveConflict(session.sessionId, item.id, 'left');
    const receipt = await service.finalizeSession(session.sessionId); assert.ok(receipt.written > 0);
    run = await service.get(run.runId); assert.equal(run.state, 'completed');
    const retry = await service.finalize(run.runId); assert.equal(retry.state, 'completed');
    assert.deepEqual(await service.finalizeSession(session.sessionId), receipt);
    await assert.rejects(service.createMerge(run.runId, novel.id), /review/);
    mode = 'complete';
  });
  await test('cancelled analysis cannot be resurrected by a late completion or failure', async () => {
    let release;
    const fake = { startAnalyses: async () => ({ runIds: ['held'], taskIds: ['world'] }), finalizeAnalyses: () => new Promise((resolve) => { release = resolve; }) };
    const service = new ImportSagaService({ analyzer: fake });
    let run = await service.start({ parsed: { chapters: [{ title: '待取消', content: '保留' }] } });
    run = await service.resume(run.runId);
    const completing = service.resume(run.runId);
    while (!release) await new Promise((resolve) => setTimeout(resolve, 1));
    await service.cancel(run.runId); release({ status: 'complete', lore: 100 });
    assert.equal((await completing).state, 'cancelled'); assert.equal((await service.get(run.runId)).state, 'cancelled');
    await assert.rejects(service.finalize(run.runId), /reviewed/);
  });
  console.log(`DATA_IMPORT_SAFETY ${total}/${total} passed (production storage/IPC with fake model and web transport)`);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => { Module._load = originalLoad; await fs.rm(root, { recursive: true, force: true }); });
