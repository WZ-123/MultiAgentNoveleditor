'use strict';
const fs = require('node:fs/promises'), path = require('node:path');
const { snapshot } = require('./resourcePlan');
const reviews = require('./reviewStore');
const { sampleProject } = require('./styleSampling');
const inFlight = new Map(), failures = new Map(), progress = new Map(), selections = new Map();
async function preview(root, options = {}) { return (await sampleProject(path.resolve(root), options)).sampling; }
async function prepare(root, options = {}) {
  root = path.resolve(root);
  const selection = JSON.stringify({coverage:options.coverage||'sample',chapters:options.chapterNames===undefined?'auto':Array.isArray(options.chapterNames)?[...options.chapterNames].sort():options.chapterNames});
  if (inFlight.has(root)) {
    if (selections.get(root) !== selection) throw Object.assign(new Error('此项目已有其他采集范围的文风总结正在进行，请等待完成'), { code: 'style_regeneration_busy' });
    return inFlight.get(root);
  }
  selections.set(root, selection);
  failures.delete(root);
  progress.set(root, { state: 'running', phase: 'sampling', startedAt: Date.now(), revision: 0 });
  const update = detail => {
    const previous = progress.get(root);
    if (!previous) return;
    const completedTool = detail.type === 'tool_completed' || detail.activity === 'tool_completed';
    const toolCalls = completedTool ? (previous.toolCalls || 0) + 1 : detail.toolCalls ?? previous.toolCalls ?? 0;
    const next = { ...previous, ...detail, toolCalls, state: 'running', revision: previous.revision + 1, lastActivityAt: Date.now() };
    progress.set(root, next); options.onProgress?.({ ...next });
  };
  const work = prepareOnce(root, { ...options, update }).catch(error => {
    failures.set(root, error.message); throw error;
  }).finally(() => { inFlight.delete(root); progress.delete(root); selections.delete(root); });
  inFlight.set(root, work);
  return work;
}
async function prepareOnce(root, options) {
  const existing = (await reviews.list(root)).find(review => review.kind === 'style-regeneration');
  if (existing) return { reviewId: existing.id, recovered: true, sampling: existing.sampling };
  const { source, sourceBaselines, sourceFiles, sampling } = await sampleProject(root, options);
  if (!sampling.sampledCharacters) throw new Error(sampling.mode === 'manual' ? '请选择至少一章有正文的采集章节' : '没有可总结的正文');
  const baseline = await snapshot(root, 'style/memory.md');
  options.update({ phase: 'extraction', sampling, sampledCharacters: sampling.sampledCharacters, sampledChapters: sampling.sampledChapters });
  const result = await (options.extractStyle || require('./styleAnalysis').extractStyle)(source, {
    sampled: true, coverage:options.coverage, abortSignal: options.abortSignal, onProgress: detail => options.update(detail),
  });
  if (!result.output?.trim()) throw new Error('未生成有效文风总结，已保留原文风');
  options.update({ phase: 'publishing' });
  const changes = [{ ...baseline, after: result.styleProfile ? require('./styleProfile').attachProfile(require('./styleProfile').readProfile(result.output).body, {...result.styleProfile,mapping:{...result.styleProfile.mapping,sampling}}) : result.output }];
  const fields = reviews.fieldsForChanges(changes, { analysisMarkdown: { 'style/memory.md': {
    ...require('./fieldEvidence').checkFieldEvidence(result.evidence, source), sourceText: source,
    verification: result.verification, authorConstraints: result.authorConstraints,
  } } });
  const publish = () => require('../store/projectTransactions').transaction(root, async () => {
    for (const source of sourceBaselines) {
      if ((await snapshot(root, source.relative)).beforeHash !== source.beforeHash) throw new Error('总结期间正文已变化，请重新总结');
    }
    if (sampling.mode === 'auto') {
      const current = (await fs.readdir(path.join(root, 'chapters'))).filter(file => file.endsWith('.md')).sort();
      if (JSON.stringify(current) !== JSON.stringify(sourceFiles)) throw new Error('总结期间章节列表已变化，请重新总结');
    }
    const review = await reviews.create(root, { kind: 'style-regeneration', sourceBaselines, sourceFiles, sampling,
      plan: { state: 'prepared', changes }, fields, candidates: [], rounds: result.rounds });
    return { reviewId: review.id, sampling };
  });
  return options.publishReview ? options.publishReview(publish) : publish();
}
async function state(root) {
  root = path.resolve(root);
  if (inFlight.has(root)) return { ...progress.get(root), state: 'running' };
  const review = (await reviews.list(root)).find(item => item.kind === 'style-regeneration');
  if (inFlight.has(root)) return { ...progress.get(root), state: 'running' };
  return review ? { state: 'review', reviewId: review.id, sampling: review.sampling }
    : failures.has(root) ? { state: 'failed', error: failures.get(root) } : { state: 'idle' };
}
module.exports = { prepare, state, preview };
