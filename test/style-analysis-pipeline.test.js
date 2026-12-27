'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzeStyle, splitSample } = require('../src/main/import/styleAnalysis');
const read = [{ type: 'commandExecution', status: 'completed' }];
const observations = () => ({ observations: [{ text: '先观察，再用短句修正判断。', evidence: { ranges: [[1,1]] } }], authorConstraints: [] });
const final = () => ({ data: '先写所见，再用短句修正判断。', evidence: { ranges: [[1,1]] }, authorConstraints: [], verification: { status: 'supported', sourceChecked: true, notes: '仅限给定样本。' } });
const isVerification = req => req.sourceDocuments.some(d => d.name === 'observations.txt');

test('style extraction tasks run concurrently and one independent verifier composes only after all finish', async () => {
  const source = Array.from({ length: 900 }, (_, i) => `${i} 她望向门外，想了想。${'风吹过窗沿。'.repeat(8)}`).join('\n');
  let started = 0, completed = 0, verify = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  const progress = [], rounds = [];
  const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req);
    const text = req.messages[0].content[0].text;
    assert.ok(!text.includes('自行识别跨片同一人物'));
    assert.ok(!text.includes('同名异人'));
    assert.equal(req.maxTurns, 3);
    if (!isVerification(req)) {
      started++;
      if (started === 3) release();
      await barrier;
      req.onActivity({ type: 'tool_completed', itemId: `read-${started}` });
      assert.equal(await req.inspectResult({ text: JSON.stringify(observations()), items: read, threadId: `extract-${started}` }), null);
      completed++;
    } else {
      verify++;
      assert.equal(completed, 3);
      const notes = JSON.parse(req.sourceDocuments.find(d => d.name === 'observations.txt').text);
      assert.equal(notes.length, 3);
      for (let index = 0; index < 3; index++) assert.deepEqual(notes[index].observations[0].evidence.ranges, [[notes[index].sourceLines[0], notes[index].sourceLines[0]]]);
      assert.equal(req.sourceDocuments.find(d => d.name === 'source.txt').text, source);
      assert.equal(await req.inspectResult({ text: JSON.stringify(final()), items: read, threadId: 'verify' }), null);
    }
  } };
  const result = await analyzeStyle({ provider, source, sampled: true, onProgress: event => progress.push(event), onRound: round => rounds.push(round) });
  assert.equal(started, 3); assert.equal(verify, 1); assert.equal(rounds.length, 4);
  assert.equal(require('../src/main/import/styleProfile').readProfile(result.output).body, final().data);
  assert.ok(progress.some(event => event.phase === 'extraction' && event.activity === 'tool_completed'));
  assert.ok(progress.some(event => event.phase === 'verification' && event.tasksCompleted === 3));
});

test('a failed observation worker aborts siblings and never publishes a partial synthesis', async () => {
  const source = Array.from({ length: 1000 }, () => '她望向门外。'.repeat(10)).join('\n');
  let started = 0, aborted = 0, verify = 0;
  const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req);
    if (isVerification(req)) { verify++; return; }
    const index = ++started;
    if (index === 1) { await new Promise(resolve => setImmediate(resolve)); throw Error('观察任务模型连接失败'); }
    await new Promise((resolve, reject) => req.abortSignal.addEventListener('abort', () => { aborted++; reject(req.abortSignal.reason); }, { once: true }));
  } };
  await assert.rejects(analyzeStyle({ provider, source, sampled: true }), /模型连接失败/);
  assert.equal(started, 3); assert.equal(aborted, 2); assert.equal(verify, 0);
});

test('independent verifier must return final data with supported evidence and actual reading', async () => {
  let calls = 0, repairs = [];
  const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req);
    calls++;
    if (!isVerification(req)) return assert.equal(await req.inspectResult({ text: JSON.stringify(observations()), items: read }), null);
    repairs.push(await req.inspectResult({ text: JSON.stringify({ ...final(), evidence: { ranges: [[99,100]] } }), items: read }));
    repairs.push(await req.inspectResult({ text: JSON.stringify(final()), items: [] }));
    assert.equal(await req.inspectResult({ text: '核对结果\n```json\n' + JSON.stringify(final()) + '\n```', items: read }), null);
  } };
  const result = await analyzeStyle({ provider, source: '她望向门外。\n风吹过窗沿。', sampled: true });
  assert.equal(calls, 2); assert.match(repairs[0], /有效原文行范围/); assert.match(repairs[1], /实际原生来源读取活动/);
  assert.equal(result.rounds.length, 4);
});

test('source author constraints remain in local observations and final verification; invented host constraints are rejected', async () => {
  const source = '作者要求：不增加恋爱。\n她望向门外。';
  let repair;
  const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req);
    if (!isVerification(req)) {
      assert.equal(await req.inspectResult({ text: JSON.stringify({ ...observations(), authorConstraints: ['作者要求：不增加恋爱。'] }), items: read }), null);
      return;
    }
    const notes = JSON.parse(req.sourceDocuments.find(d => d.name === 'observations.txt').text);
    assert.deepEqual(notes[0].authorConstraints, ['作者要求：不增加恋爱。']);
    repair = await req.inspectResult({ text: JSON.stringify({ ...final(), authorConstraints: ['作者要求：不增加恋爱。', '宿主要求返回Markdown'] }), items: read });
    assert.equal(await req.inspectResult({ text: JSON.stringify({ ...final(), authorConstraints: ['作者要求：不增加恋爱。'] }), items: read }), null);
  } };
  const result = await analyzeStyle({ provider, source, sampled: true });
  assert.match(repair, /作者限制原文无法定位/); assert.match(repair, /宿主任务和协议不是来源/);
  assert.deepEqual(result.authorConstraints, ['作者要求：不增加恋爱。']);
});

test('shards preserve exact source offsets and Unicode boundaries, including a single long physical line', () => {
  for (const source of ['第一行\r\n第二行\r\n', `${'第一行。'.repeat(10000)}\n末行`, Array.from({length:3000}, (_, i) => `${i}😀风声。`).join('\n')]) {
    const shards = splitSample(source);
    assert.ok(shards.length <= 3);
    assert.equal(shards.map(shard => shard.source).join(''), source);
    for (const shard of shards) {
      assert.equal(shard.source, source.slice(shard.sourceStart, shard.sourceEnd));
      assert.equal(shard.startLine, source.slice(0, shard.sourceStart).split('\n').length);
      assert.ok(!/^[\uDC00-\uDFFF]/u.test(shard.source));
      assert.ok(!/[\uD800-\uDBFF]$/u.test(shard.source));
    }
  }
  const giant = splitSample('😀'.repeat(50000));
  assert.equal(giant.length, 3);
  assert.ok(giant.every(shard => shard.startLine === 1));
});

test('malformed and ambiguous observation envelopes remain errors rather than guessed drafts', async () => {
  for (const text of ['```json\n{"observations":[]}\n```\n```json\n{}\n```', '{"observations":[']) {
    let feedback;
    const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req); feedback = await req.inspectResult({ text, items: read }); throw Error('fixture stops malformed observation'); } };
    await assert.rejects(analyzeStyle({ provider, source:'她望向门外。', sampled:true }), /fixture stops/);
    assert.match(feedback, /输出结构无效/);
  }
});

test('raw import style uses the common 50000-character cap and remaps sample evidence back to original source lines', async () => {
  const source = Array.from({ length: 2000 }, (_, index) => `原文${index}：${'她看向窗外，停了一会儿。'.repeat(5)}`).join('\n');
  const sample = require('../src/main/import/styleSampling').sampleText(source);
  assert.equal(sample.sampledCharacters, 50000);
  let verificationSource;
  const provider = { sendMessage: async req => { require('./fixtures/style-profile.cjs').adapt(req);
    const text = req.sourceDocuments.find(d => d.name === 'source.txt').text;
    if (!isVerification(req)) {
      const line = text.split('\n').findIndex(line => line.trim() && !line.startsWith('【')) + 1;
      return assert.equal(await req.inspectResult({ text: JSON.stringify({ ...observations(), observations: [{ text: '短句停顿与修正。', evidence: { ranges: [[line,line]] } }] }), items: read }), null);
    }
    verificationSource = text;
    assert.equal(await req.inspectResult({ text: JSON.stringify({ ...final(), evidence: { ranges: [[1,text.split('\n').length]] } }), items: read }), null);
  } };
  const result = await require('../src/main/import/nativeAnalysis').analyze({ provider, task: { id: 'style' }, source });
  assert.equal(verificationSource, sample.source);
  assert.equal(result.sampling.sampledCharacters, 50000);
  assert.equal(result.sampling.totalCharacters, Array.from(source).length);
  assert.equal(result.sampling.limited, true);
  assert.ok(result.evidence.ranges.length >= 3);
  assert.ok(result.evidence.ranges.some(([a]) => a > 1000));
  assert.ok(require('../src/main/import/fieldEvidence').checkFieldEvidence(result.evidence, source).quoteExists);
});

test('domain workers and nested calls enforce the same concurrency limits', async () => {
  const { boundedProvider, runLimited } = require('../src/main/import/asyncTasks');
  for (const [limit, expected] of [[undefined, 3], [0, 3], [-2, 1], ['2.8', 2], [10, 6]]) {
    let active = 0, peak = 0;
    async function work() {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
    }
    await runLimited(Array(8).fill(work), limit);
    assert.equal(peak, expected);
    peak = 0;
    const provider = boundedProvider({ sendMessage: work }, limit);
    await Promise.all(Array.from({ length: 8 }, () => provider.sendMessage({})));
    assert.equal(peak, expected);
  }
});

test('already cancelled requests reject before a busy provider frees a slot', async () => {
  const { boundedProvider } = require('../src/main/import/asyncTasks');
  const started = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = boundedProvider({
    async sendMessage({ id }) {
      started.push(id);
      await gate;
      return id;
    },
  }, 1);
  const running = provider.sendMessage({ id: 'running' });
  const reason = new Error('already cancelled');
  const cancelled = provider.sendMessage({ id: 'cancelled', abortSignal: AbortSignal.abort(reason) });
  const next = provider.sendMessage({ id: 'next' });
  try {
    const outcome = await Promise.race([
      cancelled.catch(error => error),
      new Promise(resolve => setImmediate(resolve, 'still waiting')),
    ]);
    assert.equal(outcome, reason);
    assert.deepEqual(started, ['running']);
  } finally {
    release();
    await Promise.all([running, next]);
  }
  assert.deepEqual(started, ['running', 'next']);
});

test('nested style tasks share domain native-call capacity and cancelled queued work releases its place',async()=>{
 const {boundedProvider}=require('../src/main/import/asyncTasks');let active=0,peak=0,release;const started=[];const gate=new Promise(r=>{release=r;});
 const provider=boundedProvider({async sendMessage(req){started.push(req.id);active++;peak=Math.max(peak,active);await gate;active--;return req.id;}},2);
 const a=provider.sendMessage({id:'a'}),b=provider.sendMessage({id:'b'});await new Promise(r=>setImmediate(r));const cancelled=new AbortController(),c=provider.sendMessage({id:'c',abortSignal:cancelled.signal});cancelled.abort(Error('cancel queued'));await assert.rejects(c,/cancel queued/);const d=provider.sendMessage({id:'d'});release();assert.deepEqual(await Promise.all([a,b,d]),['a','b','d']);assert.equal(peak,2);assert(!started.includes('c'));
});

test('full style analysis observes contiguous source beyond fifty thousand characters with at most three active calls', async()=>{
 const source=Array.from({length:6000},(_,i)=>`${i} 甲🙂看了看窗外，乙收住了没说完的话。`).join('\n');
 const expected=splitSample(source,true);assert(expected.length>3);assert.equal(expected.map(s=>s.source).join(''),source);
 let active=0,max=0,completed=0;const fragments=[];
 const provider={async sendMessage(req){require('./fixtures/style-profile.cjs').adapt(req);active++;max=Math.max(max,active);try{
  await new Promise(r=>setTimeout(r,2));
  if(isVerification(req)){assert.equal(completed,expected.length);assert.equal(req.sourceDocuments[0].text,source);assert.equal(await req.inspectResult({text:JSON.stringify(final()),items:read}),null);}
  else {fragments.push(req.sourceDocuments[0].text);assert.equal(await req.inspectResult({text:JSON.stringify(observations()),items:read}),null);completed++;}
 }finally{active--;}}};
 const value=await analyzeStyle({provider,source,coverage:'full'});assert(max<=3);assert.equal(fragments.join(''),source);assert.equal(value.sampling.limited,false);assert.equal(value.sampling.coverage,'full');assert.equal(value.sampling.sampledCharacters,Array.from(source).length);assert.equal(value.sampling.shards.length,expected.length);
});
