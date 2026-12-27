'use strict';
const path = require('node:path');
const data = require('../store/novelData');
const { assignEntityIds, characterFileName } = require('../store/entityIdentity');
const { chapterIdentityKey: fileKey, identityError } = require('../store/resourceIdentity');
const { snapshot } = require('./resourcePlan');
const { assertNotAborted } = require('./asyncTasks');
function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function mergeEdited(base, candidate, current, location = '', conflicts = []) {
  if (equal(base, candidate)) return current;
  if (equal(base, current)) return candidate;
  if (equal(candidate, current)) return current;
  if ([base, candidate, current].every((value) => value && typeof value === 'object' && !Array.isArray(value))) {
    const result = { ...current };
    for (const key of Object.keys(candidate).filter((key) => !['__proto__', 'constructor', 'prototype'].includes(key))) result[key] = mergeEdited(base[key], candidate[key], current[key], location ? `${location}.${key}` : key, conflicts);
    return result;
  }
  conflicts.push({ field: location, base, candidate, current });
  return current;
}
async function newCharacterTarget(root, occupied, id) {
  const relative = 'characters/' + characterFileName(id);
  const key = fileKey(relative);
  const baseline = occupied.has(key) ? null : await snapshot(root, relative);
  if (!baseline || baseline.before !== null) throw identityError('角色文件名已被占用：' + relative, 'resource_name_conflict');
  occupied.add(key);
  return baseline;
}

async function prepareRegeneration(root, extract, fullText, publishReview) {
  const sources = await data.listCharacterSources(root);
  const initial = Array.from(sources.values(), source => source.character);
  const baselines = Array.from(sources.values(), source => source.baseline);
  const files = baselines.map(item => path.basename(item.relative)).sort();
  const occupied = new Set(baselines.map(item => fileKey(item.relative)));
  // No card, index or memory has been touched before a valid candidate exists.
  const candidates = assignEntityIds(await extract(fullText, { existingCharacters: structuredClone(initial) }), 'character');
  if (!candidates.length) throw new Error('未提取到有效角色，保留现有角色卡');
  const changes = [];
  for (let index = 0; index < candidates.length; index++) {
    let card = candidates[index];
    const source = sources.get(card.id);
    const old = source?.character;
    if (old) {
      const proposed = { ...old, ...card, id: old.id, evidence: { ...old.evidence, ...card.evidence }, _analysisCandidates: card._analysisCandidates || {} };
      // Missing or empty extraction is not an approved deletion of saved facts.
      for (const [key, value] of Object.entries(old)) {
        if ((card[key] == null || card[key] === '' || Array.isArray(card[key]) && !card[key].length) && !card._analysisCandidates?.[key]?.length) {
          if (!['evidence', '_analysisCandidates'].includes(key)) proposed[key] = value;
          if (old.evidence?.[key]) proposed.evidence[key] = old.evidence[key];
        }
      }
      card = candidates[index] = proposed;
    }
    // Regeneration updates the reviewed card in place, including legacy names.
    const baseline = source?.baseline || await newCharacterTarget(root, occupied, card.id);
    changes.push({ ...baseline, group: card.id, logicalBefore: old ? JSON.stringify(old) : null, after: JSON.stringify({ schemaVersion: 1, ...card }, null, 2) });
  }
  // An omitted or same-named extraction is not authorization to delete a card.
  // Existing IDs not explicitly represented by candidates remain intact.
  const publish = () => require('./reviewStore').create(root, { kind: 'regeneration', candidates, files, sourceBaselines: baselines, fields: require('./reviewStore').fieldsForChanges(changes),
    plan: { changes, state: 'prepared' } });
  const review = publishReview ? await publishReview(publish) : await publish();
  return { ...review, reviewId: review.id, characters: candidates.length, removed: changes.filter((c) => c.after === null).length, needReview: true };
}
async function commitRegeneration(root, id, approved) {
  return require('../store/projectTransactions').transaction(root, async () => {
    const reviews = require('./reviewStore');
    const review = await reviews.get(root, id);
    if (review.kind !== 'regeneration') throw new Error('review kind mismatch');
    const result = await reviews.finish(root, id, approved);
    return { characters: review.candidates.length, receipt: result.receipt, cancelled: result.state === 'cancelled' };
  });
}
async function buildEnrichment(root, initial, candidates, { runId, abortSignal } = {}) {
  assertNotAborted(abortSignal);
  const changes = [], fields = [], conflicts = [], failures = [];
  const originals = new Map(initial.map(card => [card.id, card]));
  let sources, occupied;
  for (const candidate of candidates) {
    const base = originals.get(candidate.id);
    if (!base) continue;
    if (!['success', 'partial'].includes(candidate._enrichmentStatus)) { failures.push({ characterId: base.id, status: candidate._enrichmentStatus || 'no_candidate', error: candidate._enrichmentError || '未形成可审阅的补全候选' }); continue; }
    sources ??= await data.listCharacterSources(root);
    const source = sources.get(base.id);
    const current = source?.character;
    if (!current) { failures.push({ characterId: base.id, error: '角色已删除' }); continue; }
    const fieldConflicts = [];
    const merged = mergeEdited(base, candidate, current, '', fieldConflicts);
    merged._enrichmentRunId = runId;
    if (fieldConflicts.length) merged._enrichmentConflicts = fieldConflicts;
    conflicts.push(...fieldConflicts.map((c) => ({ characterId: base.id, ...c })));
    let before = source.baseline;
    // Only migrate an old literal ID filename. A hand-renamed file stays put.
    if (before.relative === 'characters/' + base.id + '.json' && characterFileName(base.id) !== base.id + '.json') {
      occupied ??= new Set(Array.from(sources.values(), row => fileKey(row.baseline.relative)));
      changes.push({ ...before, group: base.id, after: null });
      before = { ...await newCharacterTarget(root, occupied, base.id), logicalBefore: source.baseline.before };
    }
    const { relative } = before;
    changes.push({ ...before, group: base.id, after: JSON.stringify({ schemaVersion: 1, ...merged }, null, 2) });
    fields.push({ id: `${base.id}:identity`, relative, group: base.id, keys: ['_enrichmentIdentityReviewed'], identity: true, label: `${base.name}：确认网页主体及所属作品`, candidates: [{ value: true, sources: [candidate._enrichmentEvidence || {}] }] });
    for (const [key, value] of Object.entries(merged)) {
      if (key.startsWith('_') || ['id', 'name', 'schemaVersion'].includes(key) || equal(value, current[key])) continue;
      fields.push({ id: `${base.id}:${key}`, relative, group: base.id, keys: [key], originalValue: current[key], label: `${base.name} · ${require('./reviewStore').fieldLabel(key)}`, candidates: [{ value, sources: [candidate._enrichmentEvidence?.fields?.[key] || candidate._enrichmentEvidence || {}] }] });
    }
    for (const [key, proposals] of Object.entries(candidate._proposedFacts || {})) {
      if (!Array.isArray(proposals) || !proposals.length) continue;
      const correction = proposals.some(proposal => proposal.operation === 'replace');
      if (correction) {
        if (proposals.length !== 1 || !require('./enrichmentProposals').correctionField(base, key) || proposals[0].previousValue !== base[key] || typeof proposals[0].value !== 'string' || !proposals[0].value.trim()) throw new Error(`纠正候选字段或原值无效：${key}`);
        if (!equal(current[key], base[key])) {
          conflicts.push({ characterId: base.id, field: key, base: base[key], candidate: proposals[0].value, current: current[key] });
          continue;
        }
      }
      if ((!correction && !require('./enrichmentProposals').FIELDS.includes(key)) || fieldConflicts.some((c) => c.field === key)) continue;
      const id = `${base.id}:${key}`;
      const existing = fields.find((f) => f.id === id);
      const fact = { id, relative, group: base.id, keys: [key], originalValue: current[key], hasOriginalValue: true,
        label: `${base.name} · ${require('./reviewStore').fieldLabel(key)}`, candidates: proposals.map((proposal) => ({ value: proposal.value, sources: proposal.sources || [proposal] })) };
      if (existing) fields[fields.indexOf(existing)] = fact; else fields.push(fact);
    }
  }
  if (!changes.length) return { written: 0, saved: [], failures, conflicts, runId };
  const review = await require('./reviewStore').create(root, { kind: 'enrichment', runId, fields, candidates, conflicts, plan: { state: 'prepared', changes } });
  return { written: 0, saved: [], failures, conflicts, runId, needReview: true, reviewId: review.id, review };
}
async function prepareEnrichment(root, initial, candidates, options) {
  return require('../store/projectTransactions').transaction(root, () => buildEnrichment(root, initial, candidates, options));
}
module.exports = { mergeEdited, saveEnrichment: prepareEnrichment, prepareRegeneration, commitRegeneration };
