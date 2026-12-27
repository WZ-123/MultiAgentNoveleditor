'use strict';
// One durable review state for analysis facts, web facts and regeneration.
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { writeJson } = require('../store/jsonStore');
const { novelPaths } = require('../store/paths');
const { assertContainedFile, readProjectText, readOptionalProjectText, characterFileName, entityFileName } = require('../store/entityIdentity');
const storage = require('../store/projectTransactions');
const { commitPlan, conflict } = require('./resourcePlan');
const validId = id => typeof id === 'string' && /^review-[a-f0-9-]+$/u.test(id);
const summaryFile = root => path.join(root, '.mana', 'analysis-summary.json');
function mismatch() {
  return Object.assign(new Error('review target mismatch'), { code: 'recovery_required' });
}
function file(root, id) {
  if (!validId(id)) throw new Error('invalid review id');
  return path.join(root, '.mana', 'reviews', `${id}.json`);
}
function parseReview(text, root, id) {
  const review = JSON.parse(text);
  if (review?.id !== id || review.plan?.id !== id || ![1, 2].includes(review.schemaVersion)
    || typeof review.root !== 'string' || !path.isAbsolute(review.root) || storage.canonicalRoot(review.root) !== root
    || !['review', 'committed', 'cancelled', 'superseded'].includes(review.state)
    || !Array.isArray(review.plan.changes) || !Array.isArray(review.fields)
    || !review.decisions || typeof review.decisions !== 'object' || Array.isArray(review.decisions)) throw mismatch();
  if (review.state === 'committed' ? review.receipt?.planId !== id : review.receipt || review.committedAt) throw mismatch();
  if (review.state === 'superseded' ? !validId(review.supersededBy) || review.supersededBy === id : review.supersededBy) throw mismatch();
  if (review.sourceRoot && review.state === 'review') throw mismatch();
  return review;
}
async function readReview(root, id) {
  return parseReview(await readProjectText(root, file(root, id)), root, id);
}
async function readSummary(root) {
  const text = await readOptionalProjectText(root, summaryFile(root));
  if (text === null) return {};
  const summary = JSON.parse(text);
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)
    || (Object.hasOwn(summary, 'reviewId') && !validId(summary.reviewId))) throw mismatch();
  return summary;
}
// Analysis plans also carry read-only source snapshots for stale checks.
// Check the proposed bytes at creation and the actual result after decisions.
function assertAnalysisChanges(root, changes) {
  const p = novelPaths(root);
  const relativeToRoot = file => path.relative(root, file).split(path.sep).join('/');
  const outputs = new Set([p.worldMeta, p.worldLore, p.worldPlaces, p.timelineEvents,
    p.outlineMaster, p.outlineMain, p.styleMemory].map(relativeToRoot));
  for (const { relative, before, after } of changes) {
    if (after === before) continue;
    if (typeof after !== 'string') throw conflict(relative);
    if (outputs.has(relative)) continue;
    const directory = path.posix.dirname(relative);
    const fileName = directory === relativeToRoot(p.characters) ? characterFileName
      : directory === relativeToRoot(p.factions) ? entityFileName : null;
    if (!fileName) throw conflict(relative);
    for (const value of [before, after]) {
      if (value !== null && relative !== directory + '/' + fileName(JSON.parse(value).id)) throw conflict(relative);
    }
  }
}
async function create(root, input) {
  return storage.transaction(root, async tx => {
    if (input.kind === 'analysis') assertAnalysisChanges(tx.root, input.plan.changes);
    const prior = input.kind === 'analysis' ? await pendingReviews(tx.root) : [];
    const review = { ...input, schemaVersion: 2, id: `review-${randomUUID()}`, root: path.resolve(root), state: 'review', decisions: {}, createdAt: new Date().toISOString() };
    review.fields = require('./reviewOperations').bindFields(review.plan.changes, review.fields);
    review.plan.id = review.id;
    await writeJson(file(tx.root, review.id), review);
    for (const old of prior) if (old.kind === 'analysis') {
      await writeJson(file(tx.root, old.id), { ...old, state: 'superseded', supersededBy: review.id });
    }
    return review;
  });
}
function timelineSources(event, sources = []) {
  const existing = new Set(sources.map(source => JSON.stringify(source)));
  const expanded = Object.entries(event?._analysisCandidates || {}).filter(([field]) => field !== 'id').flatMap(([, candidates]) => candidates.flatMap(candidate => candidate.sources || []));
  return [...sources, ...expanded.filter(source => {
    const key = JSON.stringify(source);
    if (existing.has(key)) return false;
    existing.add(key); return true;
  })];
}
async function presentReview(root, id) {
  const review = await storage.transaction(root, tx => readReview(tx.root, id));
  // Older ledgers already contain the checked field sources inside the event
  // candidate. Expose those saved records without rewriting the ledger.
  for (const field of review.fields) if (field.jsonl) for (const candidate of field.candidates) candidate.sources = timelineSources(candidate.value, candidate.sources || []);
  return review;
}
async function pendingReviews(root) {
  const directory = path.join(root, '.mana', 'reviews');
  const names = await assertContainedFile(root, directory) ? await fs.readdir(directory) : [];
  const { reviewId } = await readSummary(root);
  let found = false;
  const pending = [];
  for (const name of names.filter(n => n.endsWith('.json'))) {
    const review = await readReview(root, name.slice(0, -5));
    if (review.id === reviewId && review.kind === 'analysis') found = true;
    if (review.state === 'review') pending.push(review);
  }
  if (reviewId && !found) throw mismatch();
  return pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
async function list(root) {
  return storage.transaction(root, tx => pendingReviews(tx.root));
}
function valueAt(object, keys) { return keys.reduce((v, k) => v?.[k], object); }
async function decide(root, id, decisions) {
  return storage.transaction(root, async tx => {
    root = tx.root;
    const review = await readReview(root, id);
    if (review.state !== 'review') throw new Error(review.state === 'cancelled' ? 'review was cancelled' : 'review is closed');
    for (const [key, choice] of Object.entries(decisions || {})) {
      const field = review.fields.find((f) => f.id === key);
      if (!field || !(choice === 'reject' || Number.isInteger(choice) && choice >= 0 && choice < field.candidates.length)) throw new Error('invalid fact decision');
      review.decisions[key] = choice;
    }
    await writeJson(file(root, id), review); return review;
  });
}
async function finish(root, id, approved) {
  return storage.transaction(root, async tx => {
    root = tx.root;
    const review = await readReview(root, id);
    if (review.state === 'committed') return review;
    if (review.state !== 'review') throw new Error(review.state === 'cancelled' ? 'review was cancelled' : 'review is closed');
    const summary = review.kind === 'analysis' ? await readSummary(root) : null;
    if (summary?.reviewId && summary.reviewId !== id) throw mismatch();
    if (!approved) {
      review.state = 'cancelled'; await writeJson(file(root, id), review);
      if (summary) await writeJson(summaryFile(root), { ...summary, reviewState: 'cancelled', characters: 0, factions: 0, timeline: 0, lore: 0, outline: 0, style: 0 });
      return review;
    }
    if (review.kind === 'style-regeneration') {
      for (const source of review.sourceBaselines || []) {
        if ((await require('./resourcePlan').snapshot(root, source.relative)).beforeHash !== source.beforeHash) throw Object.assign(new Error(`审阅后章节已变化：${source.relative}`), { code: 'stale_import_review' });
      }
      // Manual sampling binds only the explicitly chosen chapter resources.
      // Automatic/legacy samples also bind the list used for distribution.
      if (!(review.sampling?.schemaVersion === 1 && review.sampling.mode === 'manual')) {
        const current = (await fs.readdir(path.join(root, 'chapters'))).filter(n => n.endsWith('.md')).sort();
        if (JSON.stringify(current) !== JSON.stringify(review.sourceFiles)) throw Object.assign(new Error('审阅后章节列表已变化，请重新总结'), { code: 'stale_import_review' });
      }
    }
    if (review.fields.some((f) => !(f.id in review.decisions))) throw Object.assign(new Error('请逐项确认或拒绝所有候选事实'), { code: 'unresolved_facts' });
    const plan = structuredClone(review.plan);
    const rejectedIdentities = new Set(review.fields.filter((f) => f.identity && review.decisions[f.id] === 'reject').map((f) => f.group || f.relative));
    for (const change of plan.changes) if (rejectedIdentities.has(change.group || change.relative)) change.after = change.before;
    require('./reviewOperations').apply(plan, review.fields, review.decisions, rejectedIdentities);
    // Pending older reviews may bind an ID to another author's file by basename.
    if (review.kind === 'regeneration' || review.kind === 'enrichment') {
      const { listCharacterSources, normalizeCharacter } = require('../store/novelData');
      const current = await listCharacterSources(root);
      if (review.kind === 'regeneration') {
        const allowed = new Set([...review.files, ...plan.changes.map(c => path.basename(c.relative))]);
        const hashes = new Map(Array.from(current.values(), ({ baseline }) => [baseline.relative, baseline.beforeHash]));
        for (const source of review.sourceBaselines || []) {
          if (hashes.get(source.relative) !== source.beforeHash) throw conflict(source.relative);
        }
        for (const relative of hashes.keys()) if (!allowed.has(path.basename(relative))) throw conflict(relative);
      }
      const removals = new Set(plan.changes.filter(c => c.after === null).map(c => c.relative));
      for (const change of plan.changes) {
        if (rejectedIdentities.has(change.group)) continue;
        const owner = current.get(change.group)?.baseline.relative;
        if (change.after !== null && owner && owner !== change.relative && !removals.has(owner)) throw conflict(change.relative);
        for (const text of [change.before, change.after]) {
          if (text !== null && (!change.group || normalizeCharacter(JSON.parse(text), { stored: true })?.id !== change.group)) {
            throw conflict(change.relative);
          }
        }
      }
    }
    if (review.kind === 'analysis') {
      const meta = plan.changes.find((c) => c.relative === 'world/meta.json');
      if (meta) {
        const world = JSON.parse(meta.after);
        const lore = plan.changes.find((c) => c.relative === 'world/lore.md');
        const places = plan.changes.find((c) => c.relative === 'world/places.json');
        const prior = JSON.parse(meta.before || '{}');
        const loreUnchanged = ['lore', 'timeSetting', 'location', 'society', 'rules'].every((key) => (world[key] || '') === (prior[key] || ''));
        const document = places && require('../store/novelData').parsePlacesDocument(places.before);
        const placesApproved = review.fields.some(f => f.relative === meta.relative && f.keys[0] === 'places' && review.decisions[f.id] !== 'reject');
        if (document && !placesApproved) world.places = document.places;
        else if (Array.isArray(world.places)) world.places = world.places.filter(Boolean);
        meta.after = JSON.stringify(world, null, 2);
        const placesUnchanged = JSON.stringify(world.places ?? []) === JSON.stringify(document?.places ?? prior.places ?? []);
        if ((!lore && !loreUnchanged) || (!places && !placesUnchanged)) throw Object.assign(new Error('世界观审阅缺少正文版本基线，请重新分析后审阅'), { code: 'stale_import_review' });
        if (lore) lore.after = loreUnchanged
          ? lore.before : require('./worldSchema').worldLore(world);
        if (places) places.after = placesUnchanged
          ? places.before : JSON.stringify({ ...document, places: world.places }, null, 2);
      }
    }
    for (const c of plan.changes) if (c.after && c.relative.endsWith('.jsonl')) c.after = c.after.split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(Boolean).map((v) => JSON.stringify(v)).join('\n') + '\n';
    if (review.kind === 'enrichment') for (const c of plan.changes) {
      if (c.after === null || c.after === c.before || rejectedIdentities.has(c.group || c.relative)) continue;
      const card = JSON.parse(c.after); card._enrichmentStatus = 'reviewed'; card._factReviewId = review.id;
      // Operational provenance comes from the saved review, never a model fact.
      if (review.runId) card._enrichmentRunId = review.runId;
      c.after = JSON.stringify(card, null, 2);
    }
    // Candidate ledgers stay in this review, outside authoritative domain data.
    function confirmed(value) {
      if (Array.isArray(value)) return value.map(confirmed);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('_analysis') && !['_identityStatus', '_proposedFacts', '_pageSnapshot', '_enrichmentEvidence', '_enrichmentCompleteness', '_enrichmentConflicts'].includes(key)).map(([key, child]) => [key, confirmed(child)]));
    }
    for (const c of plan.changes) {
      if (!c.after || c.after === c.before) continue;
      if (c.relative.endsWith('.json')) {
        const parsed = JSON.parse(c.after);
        const object = c.relative === 'world/places.json'
          ? { ...parsed, places: confirmed(parsed.places) } : confirmed(parsed);
        object._factReviewId = review.id;
        c.after = JSON.stringify(object, null, 2);
      } else if (c.relative.endsWith('.jsonl')) {
        const originals = require('./reviewOperations').parse(c, true);
        c.after = c.after.split('\n').filter(Boolean).map((line) => {
          const value = confirmed(JSON.parse(line));
          const old = originals.find((item) => require('./reviewOperations').key(item) === require('./reviewOperations').key(value));
          return JSON.stringify(JSON.stringify(old) === JSON.stringify(value) ? old : { ...value, _factReviewId: review.id });
        }).join('\n') + '\n';
      }
    }
    // Final bytes are determined only by the persisted decisions and baselines.
    if (review.kind === 'analysis') assertAnalysisChanges(root, plan.changes);
    review.receipt = await commitPlan(root, plan, async () => {});
    review.state = 'committed'; review.committedAt = new Date().toISOString();
    await writeJson(file(root, id), review);
    if (review.kind === 'analysis') {
      summary.reviewState = 'committed'; summary.receipt = review.receipt;
      summary.status = summary.domains?.every((d) => d.status === 'complete') ? 'complete' : 'partial';
      const data = require('../store/novelData');
      summary.characters = (await data.listCharacters(root)).length;
      summary.timeline = (await data.listTimeline(root)).length;
      const world = await data.readWorld(root, { fields: ['lore'] }); summary.lore = world.lore.length;
      summary.style = require('./styleProfile').readProfile(await data.readStyleMemory(root)).body.length;
      summary.outline = (await data.readOutlineMaster(root)).length;
      summary.factions = (await fs.readdir(path.join(root, 'factions'))).filter((n) => n.endsWith('.json')).length;
      await writeJson(summaryFile(root), summary);
    }
    await require('../store/novelData').rebuildCharacterIndex(root);
    return review;
  });
}
function fieldLabel(field) {
  return ({ name: '姓名', aliases: '别名', gender: '性别', age: '年龄', role: '故事定位', appearance: '外貌', personality: '性格', background: '背景', relationships: '人物关系', storyArc: '角色经历', protagonist: '是否主角', sourceWork: '原作', originalName: '原作姓名', description: '描述', type: '类别', goals: '目标', members: '成员', conflicts: '冲突', lore: '世界设定', timeSetting: '时代背景', location: '主要地点', society: '社会结构', rules: '世界规则', isFanwork: '是否二创', referencedWorks: '原作列表', possibleFanworkOf: '原作判断', hairColor: '发色', eyeColor: '瞳色', height: '身高', figure: '体型', moeTraits: '特征', quotes: '台词', skins: '时装与形态' })[field] || field;
}
function fieldsForChanges(changes, { analysisMarkdown = {} } = {}) {
  const fields = [];
  function visit(value, keys, relative) {
    if (!value || typeof value !== 'object') return;
    for (const [field, candidates] of Object.entries(value._analysisCandidates || {})) {
      if (['id', 'evidence'].includes(field) || !candidates.length) continue;
      fields.push({ id: `${relative}:${[...keys, field].join('.')}`, relative, keys: [...keys, field], identity: field === 'name' && !keys.length, entityPath: field === 'name' && keys.length ? keys : undefined, label: `${value.name || (relative === 'world/meta.json' ? '世界观' : relative)} · ${fieldLabel(field)}`, candidates });
    }
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('_')) continue;
      if (Array.isArray(child)) child.forEach((item, index) => visit(item, [...keys, key, index], relative));
      else if (child && typeof child === 'object') visit(child, [...keys, key], relative);
    }
  }
  for (const c of changes) {
    if (!c.after) continue;
    if (['outlines/outline.md', 'outlines/main.md', 'style/memory.md'].includes(c.relative) && Object.hasOwn(analysisMarkdown, c.relative)) {
      fields.push({ id: `${c.relative}:content`, relative: c.relative, keys: [], text: true,
        label: c.relative.startsWith('outlines/') ? '大纲' : '文风', hasOriginalValue: true, originalValue: c.before,
        candidates: [{ value: c.after, sources: [analysisMarkdown[c.relative]] }] });
      continue;
    }
    if (c.relative.endsWith('.jsonl')) {
      c.after.split('\n').filter(Boolean).forEach((line, index) => {
        const event = JSON.parse(line);
        fields.push({ id: `${c.relative}:${index}`, relative: c.relative, keys: [index], jsonl: true, label: `事件 ${index + 1}`, candidates: [{ value: event, sources: timelineSources(event, [event.evidence || null]) }] });
      });
      continue;
    }
    if (!c.relative.endsWith('.json') || c.relative === 'world/places.json') continue;
    const start = fields.length;
    visit(JSON.parse(c.after), [], c.relative);
    const original = JSON.parse(c.logicalBefore || c.before || '{}');
    for (const field of fields.slice(start)) { field.group = c.group || c.relative; field.originalValue = valueAt(original, field.keys); field.hasOriginalValue = true; }
  }
  return fields;
}
module.exports = { create, get: presentReview, list, decide, finish, fieldsForChanges, fieldLabel };
