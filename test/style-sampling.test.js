'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { sampleProject, sampleText } = require('../src/main/import/styleSampling');
const regeneration = require('../src/main/import/styleRegeneration');
const reviews = require('../src/main/import/reviewStore');
async function fixture(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-style-sampling-'));
  try {
    process.env.MANA_USER_DATA_ROOT = root;
    await fs.mkdir(path.join(root, 'chapters')); await fs.mkdir(path.join(root, 'style')); await fs.mkdir(path.join(root, '.mana'));
    await fs.writeFile(path.join(root, 'style/memory.md'), '原文风\r\n');
    await run(root, (name, body) => fs.writeFile(path.join(root, 'chapters', name), body));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
const result = { output: '观察后行动，以短句收束。', evidence: { ranges: [[2, 2]] }, authorConstraints: [], verification: { status: 'supported', sourceChecked: true }, rounds: [] };
test('automatic project sample is exactly capped and dispersed across chapter order', () => fixture(async (root, write) => {
  for (let n = 1; n <= 8; n++) await write(`chapter-${String(n).padStart(3, '0')}.md`, `章节${n}开始。\n` + `${n}甲乙丙丁戊己庚辛壬癸。\n`.repeat(1800) + `章节${n}结束。`);
  const sample = await sampleProject(root), again = await sampleProject(root);
  assert.equal((await regeneration.preview(root, { chapterNames: undefined })).mode, 'auto');
  assert.equal(sample.sampling.sampledCharacters, 50000); assert.equal(sample.sampling.sampledChapters, 8);
  assert.equal(sample.source, again.source); assert.ok(sample.sampling.segments.length > 8);
  assert.ok(sample.source.includes('章节1开始。')); assert.ok(sample.source.includes('章节8结束。'));
  for (const seg of sample.sampling.segments) {
    const original = await fs.readFile(path.join(root, 'chapters', seg.file), 'utf8');
    const selected = sample.source.split('\n').slice(seg.sampleLineStart - 1, seg.sampleLineEnd).join('\n');
    assert.equal(selected, original.slice(seg.originalStart, seg.originalEnd));
    assert.equal(sample.lineMap[seg.sampleLineStart - 2], null);
  }
}));
test('short novel uses all prose and excludes recognized metadata or heading-only chapters', () => fixture(async (root, write) => {
  await write('chapter-001.md', '---\ntitle: 中文：标题\nvolume: 1\n---\n\n# 第一章\n正文。');
  await write('chapter-002.md', '---\ntitle: 空章\n---\n\n# 仅标题\n\n');
  const { sampling, source } = await sampleProject(root);
  assert.equal(sampling.sampledChapters, 1); assert.equal(sampling.sampledCharacters, Array.from('# 第一章\n正文。').length);
  assert.ok(!source.includes('volume:')); assert.ok(!source.includes('仅标题'));
  assert.equal(sampling.chapters[0].title, '中文：标题'); assert.equal(sampling.chapters[1].characters, 0);
}));
test('manual selection never samples another chapter and previews empty selection without starting', () => fixture(async (root, write) => {
  await write('chapter-001.md', '只选甲正文。\n'.repeat(15000)); await write('chapter-002.md', '未选择乙。');
  const sample = await sampleProject(root, { chapterNames: ['chapter-001.md'] });
  assert.equal(sample.sampling.mode, 'manual'); assert.equal(sample.sampling.sampledCharacters, 50000);
  assert.ok(!sample.source.includes('未选择乙')); assert.deepEqual(sample.sourceBaselines.map(s => s.relative), ['chapters/chapter-001.md']);
  const empty = await regeneration.preview(root, { chapterNames: [] });
  assert.equal(empty.sampledCharacters, 0); assert.equal(empty.chapters.length, 2);
  await assert.rejects(regeneration.prepare(root, { chapterNames: [], extractStyle: async () => result }), /请选择至少一章/);
}));
test('manual invalid, duplicate, missing and traversal names are rejected', () => fixture(async (root, write) => {
  await write('chapter-001.md', '正文。');
  for (const chapterNames of [null, 'chapter-001.md', ['../chapter-001.md'], ['..\\chapter-001.md'], ['chapter-999.md'], ['chapter-001.md', 'chapter-001.md']]) {
    await assert.rejects(sampleProject(root, { chapterNames }));
  }
}));
test('Unicode sampling keeps code points intact and preserves original physical line maps', () => {
  const original = ('😀𠀀。\r\n').repeat(15000);
  const sampled = sampleText(original);
  assert.equal(sampled.sampledCharacters, 50000); assert.equal(sampled.limited, true);
  assert.equal(sampled.lineMap.length, sampled.source.split('\n').length);
  for (const seg of sampled.segments) {
    assert.equal(original.slice(seg.originalStart, seg.originalEnd), sampled.source.split('\n').slice(seg.sampleLineStart - 1, seg.sampleLineEnd).join('\n'));
    assert.ok(!/[\uD800-\uDBFF]$/u.test(original.slice(seg.originalStart, seg.originalEnd)));
    assert.ok(!/^[\uDC00-\uDFFF]/u.test(original.slice(seg.originalStart, seg.originalEnd)));
    assert.equal(sampled.lineMap[seg.sampleLineStart - 1], seg.originalLineStart);
  }
  const small = sampleText('短文。\n第二行。'); assert.equal(small.source, '短文。\n第二行。'); assert.deepEqual(small.lineMap, [1, 2]);
});
test('automatic selection spans very many chapters and includes more short chapters to reach quota', () => fixture(async (root, write) => {
  for (let n = 1; n <= 80; n++) await write(`chapter-${String(n).padStart(3, '0')}.md`, `第${n}段。` + '甲'.repeat(1000));
  const { sampling } = await sampleProject(root);
  assert.equal(sampling.sampledCharacters, 50000); assert.ok(sampling.sampledChapters > 24);
  assert.ok(sampling.chapters[0].selected); assert.ok(sampling.chapters.at(-1).selected);
}));
test('manual preparation persists sampling identity and actual pipeline progress without touching style', () => fixture(async (root, write) => {
  await write('chapter-001.md', '采集正文。\n第二行。'); await write('chapter-002.md', '不采集。');
  const states = []; let release;
  const pending = regeneration.prepare(root, { chapterNames: ['chapter-001.md'], onProgress: state => states.push(state), extractStyle: async (source, options) => {
    assert.equal(options.sampled, true); assert.ok(!source.includes('不采集'));
    options.onProgress({ phase: 'extraction', tasksTotal: 3, tasksCompleted: 1, toolCalls: 4 });
    await new Promise(resolve => { release = resolve; });
    options.onProgress({ phase: 'verification', tasksCompleted: 3, tasksTotal: 3, toolCalls: 5 });
    return result;
  } });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const state = await regeneration.state(root); assert.equal(state.state, 'running'); assert.equal(state.toolCalls, 4); assert.equal(state.tasksCompleted, 1);
  await write('chapter-002.md', '未采集的并发编辑。'); release();
  const prepared = await pending, review = await reviews.get(root, prepared.reviewId);
  assert.equal(review.sampling.mode, 'manual'); assert.equal(review.sampling.sampledChapters, 1); assert.equal(review.sourceBaselines.length, 1);
  assert.equal(await fs.readFile(path.join(root, 'style/memory.md'), 'utf8'), '原文风\r\n');
  assert.ok(states.some(s => s.phase === 'verification')); assert.ok(states.every((s, i) => i === 0 || s.revision > states[i - 1].revision));
  await reviews.decide(root, review.id, Object.fromEntries(review.fields.map(f => [f.id, 0])));
  await reviews.finish(root, review.id, true);
  assert.equal(await fs.readFile(path.join(root, 'style/memory.md'), 'utf8'), result.output);
}));
test('sampled-source mutation blocks preparation publication and creates no stale review', () => fixture(async (root, write) => {
  await write('chapter-001.md', '原始正文。');
  await assert.rejects(regeneration.prepare(root, { chapterNames: ['chapter-001.md'], extractStyle: async () => {
    await write('chapter-001.md', '生成期间已改变。'); return result;
  } }), /正文已变化/);
  assert.deepEqual(await reviews.list(root), []); assert.equal((await regeneration.state(root)).state, 'failed');
}));
test('concurrent different sampling selections cannot silently share another source scope', () => fixture(async (root, write) => {
  await write('chapter-001.md', '甲章正文。'); await write('chapter-002.md', '乙章正文。');
  let release;
  const work = regeneration.prepare(root, { chapterNames: ['chapter-001.md'], extractStyle: async () => { await new Promise(resolve => { release = resolve; }); return result; } });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(regeneration.prepare(root, { chapterNames: ['chapter-002.md'] }), { code: 'style_regeneration_busy' });
  assert.equal((await regeneration.state(root)).state, 'running');
  const same = regeneration.prepare(root, { chapterNames: ['chapter-001.md'] });
  release(); assert.equal((await same).reviewId, (await work).reviewId);
}));

test('full coverage includes every chapter byte beyond the sample cap and binds a distinct running selection', () => fixture(async (root, write) => {
  for(let n=1;n<=30;n++)await write(`chapter-${String(n).padStart(3,'0')}.md`,`第${n}章\n`+`甲🙂乙${n}。\n`.repeat(500));
  const full=await sampleProject(root,{coverage:'full'}),sample=await sampleProject(root);
  assert.equal(full.sampling.coverage,'full');assert.equal(full.sampling.sampledCharacters,full.sampling.totalCharacters);assert(full.sampling.sampledCharacters>50000);assert.equal(full.sampling.sampledChapters,30);assert.equal(sample.sampling.sampledCharacters,50000);
  for(const baseline of full.sourceBaselines){const segments=full.sampling.segments.filter(s=>s.file===path.basename(baseline.relative));assert.equal(segments.length,1);assert.equal(segments[0].originalStart,0);assert.equal(segments[0].originalEnd,baseline.before.length);}
  let release;const pending=new Promise(r=>release=r);
  const working=regeneration.prepare(root,{coverage:'full',extractStyle:async()=>{await pending;return result;}});await new Promise(r=>setTimeout(r,30));
  await assert.rejects(regeneration.prepare(root,{}),{code:'style_regeneration_busy'});release();await working;
}));
test('full project coverage cannot silently mean a selected subset or an unknown scope',()=>fixture(async(root,write)=>{await write('chapter-001.md','正文。');await assert.rejects(sampleProject(root,{coverage:'full',chapterNames:['chapter-001.md']}),/不能同时指定/);await assert.rejects(sampleProject(root,{coverage:'unknown'}),/无效/);}));
