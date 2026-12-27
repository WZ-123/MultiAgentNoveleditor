'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { prepareCandidate } = require('../src/main/import/nativeCharacterResearch');
const { createEvidenceReview, checkAnchors } = require('../src/main/import/nativeEvidenceReview');
const { materialize } = require('../src/main/import/enrichmentProposals');
const data = require('../src/main/store/novelData');
const updates = require('../src/main/import/characterUpdates');
const reviews = require('../src/main/import/reviewStore');
const base = { id: 'cat', name: '猫', gender: '原记录将说话者误写为国王', background: '原有有效资料。', authorNote: '只采用正文版本', _importAuthorConstraints: ['未知性别保持未知'], _importVerification: { status: 'unresolved', reason: '原文未确定性别' } };
const url = 'https://example.test/original';
const text = '原作中的猫。王后说“砍掉他的头”。新事实原句。';
function body() { return { sources: [{ id: 's', url, identityStatus: 'supported', identityQuote: '原作中的猫。' }], sourceFacts: [{ field: 'background', value: '新事实。', evidence: [{ sourceId: 's', quote: '新事实原句。' }] }], corrections: [{ field: 'gender', previousValue: base.gender, value: '性别未确定；原句说话者为王后。', evidence: [{ sourceId: 's', quote: '王后说“砍掉他的头”。' }] }] }; }
function response(value) { return { text: JSON.stringify(value), turnId: 'fixture', researchActivity: [{ type: 'pageFetch', url }], webEvidence: { blocks: [{ id: 'web', url, text }] } }; }
async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-enrichment-correction-'));
  process.env.MANA_USER_DATA_ROOT = path.join(dir, 'application-data');
  await data.writeCharacter(dir, base);
  const original = await data.readCharacter(dir, base.id);
  return { dir, original, candidate: prepareCandidate(original, {}, response(body())) };
}
async function approve(dir, id) { const review = await reviews.get(dir, id); await reviews.decide(dir, id, Object.fromEntries(review.fields.map(field => [field.id, 0]))); return reviews.finish(dir, id, true); }

test('ordinary source facts append while an explicit correction materializes the final full profile', () => {
  const original = structuredClone(base), parsed = body();
  const result = prepareCandidate(base, {}, response(parsed));
  assert.deepEqual(base, original); assert.equal(result.gender, base.gender);
  assert.equal(result._proposedFacts.background[0].value, '原有有效资料。\n新事实。');
  assert.equal(result._proposedFacts.gender[0].value, parsed.corrections[0].value);
  assert.equal(result._proposedFacts.gender[0].previousValue, base.gender);
  assert.equal(result._proposedFacts.gender[0].sources[0].evidenceBlockId, 'web');
  const full = materialize(base, parsed).profile;
  assert.equal(full.gender, parsed.corrections[0].value); assert.equal(full.authorNote, base.authorNote);
  assert.deepEqual(full._importAuthorConstraints, base._importAuthorConstraints);
});

test('correction rejects identity, metadata, author notes, missing fields, wrong types, stale old values and ambiguous operations', () => {
  for (const field of ['id', 'name', '_importAuthorConstraints', '_importVerification', 'authorNote', 'constructor', 'notPresent']) {
    const parsed = body(); parsed.corrections[0].field = field; parsed.corrections[0].previousValue = base[field];
    assert.throws(() => materialize(base, parsed), /纠正字段/);
  }
  const stale = body(); stale.corrections[0].previousValue += '改变'; assert.throws(() => materialize(base, stale), /基线/);
  const duplicate = body(); duplicate.corrections.push(duplicate.corrections[0]); assert.throws(() => materialize(base, duplicate), /歧义/);
  const ambiguous = body(); ambiguous.corrections[0] = { ...ambiguous.corrections[0], field: 'background', previousValue: base.background }; assert.throws(() => materialize(base, ambiguous), /歧义/);
  for (const value of ['', null, 42]) { const parsed = body(); parsed.corrections[0].value = value; assert.throws(() => materialize(base, parsed), /新值/); }
});

test('corrections use actual page anchors and require the same supported semantic/version review', async () => {
  const parsed = body(), reviewer = createEvidenceReview(base);
  const first = await reviewer.inspect(response(parsed), 0);
  assert.ok(first.includes('实际拼装后的完整资料')); assert.ok(first.includes(parsed.corrections[0].value)); assert.ok(first.includes(base._importAuthorConstraints[0]));
  assert.equal(reviewer.rounds[0].profile.gender, parsed.corrections[0].value);
  parsed.verification = { facts: [{ index: 0, status: 'supported', reason: '正文版本支持新增事实' }] };
  assert.ok(await reviewer.inspect(response(parsed), 1), 'fact support cannot substitute for correction support');
  parsed.verification.corrections = [{ index: 0, status: 'supported', reason: '原作说话者直接支持纠正，仍不确定性别' }];
  const final = response(parsed); assert.equal(await reviewer.inspect(final, 2), null);
  assert.equal(final.evidenceReview.final.corrections[0].status, 'supported');
  assert.equal(parsed.verification.profile, undefined, 'no redundant profile marker gate');
  parsed.corrections[0].evidence[0].quote = '不存在的拼造原句';
  assert.ok(checkAnchors(parsed, final.webEvidence, base).some(issue => issue.location.startsWith('corrections')));
  assert.throws(() => prepareCandidate(base, {}, response(parsed)), /纠正依据/);
});

test('a corrected field is reviewed explicitly and saved with old facts, author limits and provenance intact', async () => {
  const { dir, original, candidate } = await fixture();
  try {
    const prepared = await updates.saveEnrichment(dir, [original], [candidate]);
    const review = await reviews.get(dir, prepared.reviewId);
    assert.equal(review.fields.find(field => field.keys[0] === 'gender').originalValue, original.gender);
    assert.equal((await data.readCharacter(dir, base.id)).gender, original.gender);
    await approve(dir, review.id);
    const saved = await data.readCharacter(dir, base.id);
    assert.equal(saved.gender, body().corrections[0].value); assert.equal(saved.background, '原有有效资料。\n新事实。');
    assert.deepEqual(saved._importAuthorConstraints, original._importAuthorConstraints); assert.deepEqual(saved._importVerification, original._importVerification);
    assert.equal(saved.authorNote, original.authorNote);
    assert.equal(review.candidates[0]._enrichmentEvidence.corrections[0].previousValue, original.gender);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('rejecting correction preserves its original bytes while accepting independent additions', async () => {
  const { dir, original, candidate } = await fixture();
  try {
    const prepared = await updates.saveEnrichment(dir, [original], [candidate]);
    const review = await reviews.get(dir, prepared.reviewId);
    await reviews.decide(dir, review.id, Object.fromEntries(review.fields.map(field => [field.id, field.keys[0] === 'gender' ? 'reject' : 0])));
    await reviews.finish(dir, review.id, true);
    const saved = await data.readCharacter(dir, base.id);
    assert.equal(saved.gender, original.gender); assert.equal(saved.background, '原有有效资料。\n新事实。');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a current author edit before preparation becomes a conflict and cannot be replaced by the old correction', async () => {
  const { dir, original, candidate } = await fixture();
  try {
    await data.writeCharacter(dir, { ...original, gender: '作者的新编辑' });
    const prepared = await updates.saveEnrichment(dir, [original], [candidate]);
    assert.ok(prepared.conflicts.some(conflict => conflict.field === 'gender'));
    const review = await reviews.get(dir, prepared.reviewId);
    assert.ok(!review.fields.some(field => field.keys[0] === 'gender'));
    await approve(dir, prepared.reviewId);
    assert.equal((await data.readCharacter(dir, base.id)).gender, '作者的新编辑');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('review-time edits stop the entire formal transaction and leave both correction and addition unsaved', async () => {
  const { dir, original, candidate } = await fixture();
  try {
    const prepared = await updates.saveEnrichment(dir, [original], [candidate]);
    await data.writeCharacter(dir, { ...original, gender: '审阅期间编辑' });
    await assert.rejects(approve(dir, prepared.reviewId), { code: 'stale_import_review' });
    const saved = await data.readCharacter(dir, base.id);
    assert.equal(saved.gender, '审阅期间编辑'); assert.equal(saved.background, original.background);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('storage preparation independently rejects forged correction baselines and protected targets', async () => {
  const { dir, original, candidate } = await fixture();
  try {
    candidate._proposedFacts.gender[0].previousValue = '伪造旧值';
    await assert.rejects(updates.saveEnrichment(dir, [original], [candidate]), /纠正候选/);
    delete candidate._proposedFacts.gender;
    candidate._proposedFacts._importAuthorConstraints = [{ operation: 'replace', previousValue: original._importAuthorConstraints, value: '新限制' }];
    await assert.rejects(updates.saveEnrichment(dir, [original], [candidate]), /纠正候选/);
    assert.equal((await data.readCharacter(dir, base.id)).gender, original.gender);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a supported correction survives an unrelated citation repair followed by an empty corrections list', async () => {
  const reviewer = createEvidenceReview(base), parsed = body();
  parsed.aliases = [{ value: '别名', sourceId: 's', quote: '不存在的别名引文' }];
  parsed.verification = { facts: [{ index: 0, status: 'supported', reason: '原作有据' }], corrections: [{ index: 0, status: 'supported', reason: '原作支持修正说话者' }] };
  const first = response(parsed);
  assert.ok(await reviewer.inspect(first, 0));
  const correction = structuredClone(parsed.corrections[0]);
  parsed.aliases = []; parsed.corrections = []; parsed.verification.corrections = [];
  parsed.verification.notes = '没有新增纠正';
  const final = response(parsed);
  assert.equal(await reviewer.inspect(final, 1), null);
  assert.deepEqual(final.evidenceReview.resolvedCandidate.corrections, [correction]);
  assert.deepEqual(final.evidenceReview.rounds[1].rawCandidate.corrections, []);
  assert.equal(final.evidenceReview.rounds[1].profile.gender, correction.value);
  assert.equal(prepareCandidate(base, {}, final)._proposedFacts.gender[0].value, correction.value);
  assert.equal(JSON.parse(final.text).corrections.length, 0, 'raw model response is never rewritten');
});

test('an explicit retraction removes the proposed correction without guessing from notes or empty output', async () => {
  const reviewer = createEvidenceReview(base), parsed = body();
  parsed.verification = { facts: [{ index: 0, status: 'supported', reason: '原作有据' }], corrections: [{ index: 0, status: 'supported', reason: '原作支持修正' }] };
  await reviewer.inspect(response(parsed), 0);
  parsed.corrections = []; parsed.retractCorrections = ['gender']; parsed.verification.corrections = [];
  const final = response(parsed);
  assert.equal(await reviewer.inspect(final, 1), null);
  assert.deepEqual(final.evidenceReview.resolvedCandidate.corrections, []);
  assert.equal(final.evidenceReview.rounds.at(-1).profile.gender, base.gender);
  assert.equal(prepareCandidate(base, {}, final)._proposedFacts.gender, undefined);
});

test('unsupported or fabricated corrections are never retained as an accepted draft', async () => {
  for (const fabrication of [false, true]) {
    const reviewer = createEvidenceReview(base), parsed = body();
    parsed.verification = { facts: [{ index: 0, status: 'supported', reason: '原作有据' }], corrections: [{ index: 0, status: fabrication ? 'supported' : 'unknown', reason: '测试意见' }] };
    if (fabrication) parsed.corrections[0].evidence[0].quote = '不存在的纠正依据';
    assert.ok(await reviewer.inspect(response(parsed), 0));
    parsed.corrections = []; parsed.verification.corrections = [];
    const final = response(parsed);
    assert.equal(await reviewer.inspect(final, 1), null);
    assert.deepEqual(final.evidenceReview.resolvedCandidate.corrections, []);
    assert.equal(final.evidenceReview.rounds.at(-1).profile.gender, base.gender);
  }
});

test('enrichment binds the actual card, never the file named after its ID', async t => {
  const { dir } = await fixture();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const left = path.join(dir, 'characters/left.json');
  const right = path.join(dir, 'characters/a.json');
  const a = { id: 'a', name: '小甲', bio: '甲的旧传', custom: { keep: 1 } };
  const b = JSON.stringify({ id: 'b', name: '小乙', bio: '乙的旧传' });
  await fs.writeFile(left, JSON.stringify(a));
  await fs.writeFile(right, b);
  const initial = await data.listCharacters(dir);
  const candidate = { ...initial.find(card => card.id === 'a'), bio: '新甲的传', _enrichmentStatus: 'success' };
  const prepared = await updates.saveEnrichment(dir, initial, [candidate], { runId: 'enrich-A' });
  await approve(dir, prepared.reviewId);
  assert.equal(await fs.readFile(right, 'utf8'), b);
  const saved = JSON.parse(await fs.readFile(left));
  assert.equal(saved.bio, candidate.bio);
  assert.deepEqual(saved.custom, a.custom);

  // Previously prepared reviews could delete A and apply its fields to B.
  const plans = require('../src/main/import/resourcePlan');
  const bad = await reviews.create(dir, { kind: 'enrichment', fields: [], plan: { changes: [
    { ...await plans.snapshot(dir, 'characters/left.json'), group: 'a', after: null },
    { ...await plans.snapshot(dir, 'characters/a.json'), group: 'a', after: JSON.stringify(candidate) },
  ] } });
  await assert.rejects(reviews.finish(dir, bad.id, true), { code: 'stale_import_review' });
  assert.equal(await fs.readFile(right, 'utf8'), b);
  assert.deepEqual(JSON.parse(await fs.readFile(left)), saved);
});

test('regeneration keeps a legacy card path and rejects an occupied new filename', async t => {
  const { dir } = await fixture();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'characters/old.json');
  await fs.writeFile(file, JSON.stringify({ name: '旧名', extension: { keep: true } }));
  const prepare = card => updates.prepareRegeneration(dir, async () => [card], '章节');
  const plans = require('../src/main/import/resourcePlan');
  const old = await plans.snapshot(dir, 'characters/old.json');
  const duplicate = await plans.snapshot(dir, 'characters/旧名.json');
  const legacy = await reviews.create(dir, { kind: 'regeneration', files: ['old.json', 'cat.json'], sourceBaselines: [old],
    fields: [], plan: { changes: [{ ...duplicate, group: '旧名', after: JSON.stringify({ id: '旧名', name: '新名' }) }] } });
  await assert.rejects(reviews.finish(dir, legacy.id, true), { code: 'stale_import_review' });
  await assert.rejects(fs.access(path.join(dir, duplicate.relative)), { code: 'ENOENT' });
  const review = await prepare({ id: '旧名', name: '新名' });
  await approve(dir, review.reviewId);
  const saved = JSON.parse(await fs.readFile(file));
  assert.equal(saved.name, '新名');
  assert.equal(saved.id, '旧名');
  assert.deepEqual(saved.extension, { keep: true });
  for (const id of ['old', 'OLD']) {
    await assert.rejects(prepare({ id, name: '另一个角色' }), { code: 'resource_name_conflict' });
  }
  assert.deepEqual(JSON.parse(await fs.readFile(file)), saved);
});
