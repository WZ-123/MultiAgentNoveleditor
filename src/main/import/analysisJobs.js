'use strict';

/** Import analysis: native full-source reading per domain, durable source results,
 * explicit completeness, and verified staging commits. Model calls use the
 * application's native provider; no subagent process owns persistence. */

const fs = require('node:fs').promises;
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const nativeProvider = require('../codex-runtime/nativeProvider');
const eventBus = require('../events/appEventBus');
const { boundedProvider, runLimited, assertNotAborted } = require('./asyncTasks');
const { writeJson } = require('../store/jsonStore');
const { assertContainedFile, assertProjectFile, assignEntityIds, entityFileName, characterFileName } = require('../store/entityIdentity');
const { normalizeWorld, worldLore } = require('./worldSchema');
const { snapshot, commitPlan, conflict, digest } = require('./resourcePlan');
const storage = require('../store/projectTransactions');
const { contentHashExact } = require('../store/resourceIdentity');
const { attachEvidence } = require('./nativeAnalysis');

const TASK_DEFS = require('../../domain/importAnalysisTasks.json');

const TASK_PROMPTS = {
  characters: '提取角色。返回数组；字段 id、name、aliases、gender、age、role、appearance、personality、background、quotes、relationships（with/type）、storyArc、protagonist、sourceWork、originalName；aliases和relationships为数组，protagonist为布尔值或null，其余字段为文本字符串。能力、经历和作者限制保存在合适字段，不因字段名称遗漏资料。',
  factions: '提取组织、势力和派系。返回数组；字段 id、name、aliases、type、description、members、goals、conflicts。',
  timeline: '提取实际发生的事件，按故事时间整理。返回数组；字段 id、timestamp、title、event、type、importance、involvedCharacters。未知时间留空。',
  world: '提取世界观。返回对象；字段 lore、timeSetting、location、society、rules、places（id/name/type/description）、isFanwork（未知为null）、referencedWorks、possibleFanworkOf。',
  outline: '整理有原文依据的剧情大纲、章节事件、人物关系和未解线索，返回 Markdown 字符串。',
  style: require('./styleAnalysis').STYLE_INSTRUCTION,
};

// Store pending results keyed by stagingDir
const _pending = new Map();

async function _runAnalysis({ provider, tier, task, source, abortSignal, onRound, draftText, reviewFeedback }) {
  return require('./nativeAnalysis').analyze({ provider, tier, task, instruction: TASK_PROMPTS[task.id], source, abortSignal, onRound, draftText, reviewFeedback });
}

async function readAnalysisRecord(root, relative) {
  const { before } = await snapshot(root, relative);
  if (before === null) return null;
  const value = JSON.parse(before);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`分析记录损坏：${relative}`);
  return value;
}

function invalidRecovery() {
  return Object.assign(new Error('分析记录无法核对，请重新分析并审阅候选内容'), { code: 'recovery_required', retryable: true });
}

// Recovery can present a pending review or an existing receipt. A plan alone
// cannot authorize a commit, even if the summary no longer has a review ID.
async function recoverAnalysis(root, restart) {
  const plan = await readAnalysisRecord(root, '.mana/analysis-commit.json');
  const summary = await readAnalysisRecord(root, '.mana/analysis-summary.json');
  if (restart || (!plan && !summary)) return null;
  if (!summary || typeof plan?.id !== 'string' || !Array.isArray(plan.changes)
      || !['partial', 'complete'].includes(summary.status)) throw invalidRecovery();
  if (plan.id.startsWith('review-')) {
    if (summary.reviewId !== undefined && summary.reviewId !== plan.id) throw invalidRecovery();
    const review = await require('./reviewRecords').get(root, plan.id);
    if (review.kind !== 'analysis' || review.state === 'superseded' || summary.reviewState !== review.state
        || !isDeepStrictEqual(review.plan, plan) || !isDeepStrictEqual(review.receipt, summary.receipt)) throw invalidRecovery();
    return { ...summary, reviewId: review.id };
  }
  if (!/^analysis-[0-9]+$/u.test(plan.id) || summary.reviewId || summary.reviewState) throw invalidRecovery();
  // Older standalone commits have a journal. A nested staging transaction
  // persisted the receipt atomically in both records instead.
  const committed = await storage.committedReceipt(root, plan);
  const receipt = committed || plan.receipt;
  if ((!committed && (plan.state !== 'committed' || !isDeepStrictEqual(plan.receipt, summary.receipt)))
      || receipt?.planId !== plan.id || receipt.resources?.length !== plan.changes.length
      || plan.changes.some((change, index) => {
        const resource = receipt.resources[index];
        return resource?.path !== change.relative || resource.beforeHash !== change.beforeHash
          || digest(change.before) !== change.beforeHash || resource.afterHash !== digest(change.after);
      })) throw invalidRecovery();
  return { ...summary, receipt };
}

async function startAnalyses(stagingDir, options = {}) {
  const abortSignal = options.abortSignal;
  assertNotAborted(abortSignal);
  const recoverySummary = await storage.exclusive(stagingDir, () => recoverAnalysis(stagingDir, options.restart));
  assertNotAborted(abortSignal);
  if (recoverySummary) {
    _pending.set(stagingDir, { recoverySummary, abortSignal });
    return { runIds: [], taskIds: [], recovered: true, chunkCount: recoverySummary.chunkCount };
  }
  const chaptersDir = path.join(stagingDir, 'chapters');
  await assertContainedFile(stagingDir, chaptersDir);
  const sourceBaselines = [];
  let fullText = '';
  for (const file of (await fs.readdir(chaptersDir)).sort()) {
    if (!file.endsWith('.md')) continue;
    assertNotAborted(abortSignal);
    const chapter = await snapshot(stagingDir, `chapters/${file}`);
    if (chapter.before === null) throw conflict(chapter.relative);
    sourceBaselines.push({ ...chapter, after: chapter.before });
    fullText += `\n\n【来源章节：${file}】\n${chapter.before}`;
  }
  if (!fullText) return { runIds: [], taskIds: [] };
  const hints = await snapshot(stagingDir, 'sources/analysis-hints.md');
  if (hints.before !== null) sourceBaselines.push({ ...hints, after: hints.before });
  const analysisSource = hints.before ? `【用户设定与导入线索】\n${hints.before}\n\n【小说正文】\n${fullText}` : fullText;
  const sourceFile = `.mana/analysis-sources/${contentHashExact(analysisSource)}.txt`;
  const checkpointFile = '.mana/analysis-progress.json';
  const saved = await readAnalysisRecord(stagingDir, checkpointFile);
  const { PROTOCOL } = require('./nativeAnalysis');
  const fingerprintFor = protocol => contentHashExact(JSON.stringify({ source: analysisSource, prompts: TASK_PROMPTS, protocol }));
  const fingerprint = fingerprintFor(PROTOCOL);
  let compatibleVersion;
  if (saved && saved.fingerprint !== fingerprint) {
    compatibleVersion = [16, 17, 18, 19].find(version => {
      const protocol = { ...PROTOCOL, version };
      if (version === 16) delete protocol.characterCompleteness;
      return saved.fingerprint === fingerprintFor(protocol);
    });
  }
  const compatible = Boolean(compatibleVersion);
  const checkpoint = saved?.fingerprint === fingerprint || compatible ? { ...saved, fingerprint } : { fingerprint, domains: {}, rounds: {}, schemaVersion: 5 };
  if (![checkpoint.domains, checkpoint.rounds].every(value => value && typeof value === 'object' && !Array.isArray(value))
      || Object.entries(checkpoint.domains).some(([id, result]) => result?.taskId !== id)
      || Object.values(checkpoint.rounds).some(rounds => !Array.isArray(rounds))) {
    throw new Error('分析检查点与任务不匹配');
  }
  const forced=options.forceDomains||[];
  if(!Array.isArray(forced)||forced.some(id=>!TASK_DEFS.some(task=>task.id===id)))throw new Error('无效的重分析类别');
  if(options.reviewFeedback!==undefined&&(typeof options.reviewFeedback!=='string'||options.reviewFeedback.length>4000))throw new Error('无效的核对问题');
  for(const id of new Set([...(compatible?['characters']:[]),...forced])){
    const cached=checkpoint.domains[id];
    if(cached||checkpoint.rounds[id])checkpoint.invalidatedDomains=[...(checkpoint.invalidatedDomains||[]),{domain:id,reason:compatible?'character_completeness_protocol_upgrade':'explicit_reanalysis',result:cached||null,rounds:checkpoint.rounds[id]||[]}];
    if(cached&&parseTaskResult(cached).status==='complete'&&id!=='style'){
      checkpoint.reviewDrafts||={};checkpoint.reviewDrafts[id]={data:['outline'].includes(id)?cached.output:JSON.parse(cached.output),authorConstraints:cached.authorConstraints||[],verification:cached.verification,evidence:cached.evidence,...(cached.characterCoverage?{chapterCoverage:cached.characterCoverage}:{})};
    }
    delete checkpoint.domains[id];delete checkpoint.rounds[id];
  }
  if(compatible)checkpoint.protocolMigration={from:compatibleVersion,to:20,reusedDomains:Object.keys(checkpoint.domains),invalidatedDomains:['characters']};
  const source = await snapshot(stagingDir, sourceFile);
  if (source.before !== null && source.before !== analysisSource) throw conflict(sourceFile);
  const legacySource = await snapshot(stagingDir, '.mana/analysis-source.txt');
  await assertProjectFile(stagingDir, path.join(stagingDir, '.mana', 'analysis-results.json'));
  assertNotAborted(abortSignal);
  const { provider: native, tier } = await nativeProvider.createNativeCodexProvider();
  const provider = boundedProvider(native, options.concurrency);
  assertNotAborted(abortSignal);
  if (source.before === null) await storage.writeFile(path.join(stagingDir, sourceFile), analysisSource);
  if (legacySource.before !== analysisSource) await storage.writeFile(path.join(stagingDir, legacySource.relative), analysisSource);
  const runIds = TASK_DEFS.map(task => `import-${task.id}-${Date.now().toString(36)}`);
  const taskIds = TASK_DEFS.map(task => task.id);
  // Serialize checkpoints even though independent domain conversations run concurrently.
  let saving = Promise.resolve();
  const persist = () => { const copy = structuredClone(checkpoint); saving = saving.then(() => writeJson(path.join(stagingDir, checkpointFile), copy)); return saving; };
  const promise = runLimited(TASK_DEFS.map((task, index) => async () => {
    const cached = checkpoint.domains[task.id];
    if (cached && parseTaskResult(cached).status === 'complete') {
      options.onProgress?.({ taskId: task.id, status: 'done' });
      return cached;
    }
    options.onProgress?.({ taskId: task.id, status: 'running' });
    eventBus.emit({ runId: runIds[index], subagentId: 'sa-import-analyzer', kind: 'running', data: { label: task.label } });
    let result;
    try {
      const priorDraft=checkpoint.reviewDrafts?.[task.id]||(task.id==='characters'?checkpoint.characterReviewDraft:null);
      const draftText = priorDraft?JSON.stringify(priorDraft):checkpoint.rounds[task.id]?.filter(round => round.phase === 'extraction').at(-1)?.text;
      result = await _runAnalysis({ provider, tier, task, source: analysisSource, abortSignal, draftText, reviewFeedback:options.reviewFeedback, onRound: async round => {
        (checkpoint.rounds[task.id] ||= []).push(round); await persist();
        eventBus.emit({ runId: runIds[index], subagentId: 'sa-import-analyzer', kind: 'running', data: { label: `${task.label}：正在核对完整来源` } });
      } });
    } catch (error) {
      assertNotAborted(abortSignal);
      result = { taskId: task.id, chunkIndex: 0, error: error.message, output: '' };
    }
    checkpoint.domains[task.id] = result; await persist();
    options.onProgress?.({ taskId: task.id, status: parseTaskResult(result).status === 'complete' ? 'done' : 'error' });
    eventBus.emit({ runId: runIds[index], subagentId: 'sa-import-analyzer', kind: result.error ? 'error' : 'done', data: { label: task.label, message: result.error } });
    return result;
  }), options.concurrency, abortSignal);
  // Attach immediately: cancellation before finalize must not be an unhandled rejection.
  promise.catch(() => {});
  _pending.set(stagingDir, { promise, abortSignal, chunkMode: false, chunkCount: 1, sourceText: analysisSource, sourceFile, sourceBaselines });
  return { runIds, taskIds, chunkMode: false, chunkCount: 1 };
}

function parseTaskResult(result) {
  if (result.error) return { status: 'failed', error: result.error };
  const text = String(result.output || '').trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '').trim();
  if (!text) return { status: 'failed', error: 'empty output' };
  if (['outline', 'style'].includes(result.taskId)) {
    const value = _cleanAnalysisMarkdown(text);
    return value.trim() ? { status: 'complete', value } : { status: 'failed', error: 'analysis has no substantive content' };
  }
  try {
    const value = JSON.parse(text);
    if (result.taskId === 'world') return { status: 'complete', value: normalizeWorld(value) };
    if (!Array.isArray(value) || value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('expected array of objects');
    if (['characters', 'factions'].includes(result.taskId)) assignEntityIds(value, result.taskId);
    return { status: 'complete', value };
  } catch (error) {
    // Recovered objects are evidence for review, never an authoritative full result.
    const recovered = result.taskId === 'world' ? _parseJson(text) : _parseJsonArray(text);
    return { status: recovered && (Array.isArray(recovered) ? recovered.length : true) ? 'partial' : 'failed',
      value: recovered, error: `invalid or truncated JSON: ${error.message}` };
  }
}

/**
 * Await pending results and write to staging project files.
 * Throws if ALL tasks failed (so the frontend sees the error).
 */
async function finalizeAnalyses(stagingDir) {
  const pending = _pending.get(stagingDir);
  if (!pending) throw Object.assign(new Error('analysis state is missing; resume analysis from its checkpoint'), { code: 'provider_state_lost', retryable: true });
  try {
    if (pending.recoverySummary) {
      assertNotAborted(pending.abortSignal);
      return pending.recoverySummary;
    }
    const raw = await pending.promise;
    assertNotAborted(pending.abortSignal);
    const parsed = raw.map((result) => ({ ...result, ...parseTaskResult(result) }));
    const recovery = { schemaVersion: 2, results: parsed, completedAt: new Date().toISOString() };
    await writeJson(path.join(stagingDir, '.mana', 'analysis-results.json'), recovery);
    const domains = TASK_DEFS.map((task) => {
      const results = parsed.filter((result) => result.taskId === task.id);
      return { taskId: task.id, status: results.length === 1 && results.every((result) => result.status === 'complete') ? 'complete'
        : results.some((result) => result.status !== 'failed') ? 'partial' : 'failed', errors: results.filter((r) => r.error).map((r) => ({ chunkIndex: r.chunkIndex, error: r.error })) };
    });
    if (domains.every((task) => task.status === 'failed')) throw Object.assign(new Error('AI 分析全部失败；已保留原始输出，现有资料未改动'), { code: 'analysis_failed', retryable: true });
    const sourceText = pending.sourceText;
    const sourceFile = pending.sourceFile || '.mana/analysis-source.txt';
    const merged = { characters: [], factions: [], timeline: [], world: normalizeWorld(), outline: '', style: '' };
    for (const result of parsed.filter(r => r.status === 'complete')) {
      const context = { _importAuthorConstraints: result.authorConstraints || [], _importVerification: result.verification };
      merged[result.taskId] = Array.isArray(result.value) ? result.value.map(item => ({ ...item, ...context }))
        : result.taskId === 'world' ? { ...result.value, ...context } : result.value;
    }
    for (const key of ['characters', 'factions', 'timeline']) merged[key] = (merged[key] || []).map(item => attachEvidence(item, sourceText, sourceFile));
    merged.world = attachEvidence(normalizeWorld(merged.world), sourceText, sourceFile);
    merged.world.places = merged.world.places.map(item => item.evidence ? attachEvidence(item, sourceText, sourceFile) : item);
    const changes = [...(pending.sourceBaselines || [])];
    async function add(relative, after) { changes.push({ ...await snapshot(stagingDir, relative), after }); }
    const result = { characters: 0, factions: 0, timeline: 0, outline: 0, lore: 0, style: 0,
      chunkMode: pending.chunkMode, chunkCount: pending.chunkCount, domains, status: domains.every((d) => d.status === 'complete') ? 'complete' : 'partial', recoveryFile: '.mana/analysis-results.json' };
    result.factConflicts = [...merged.characters, ...merged.factions, merged.world, ...merged.world.places].flatMap((entity) => Object.entries(entity._analysisConflicts || {}).map(([field, candidates]) => ({ name: entity.name || 'world', field, candidates })));
    if (result.factConflicts.length) result.status = 'partial';
    for (const domain of domains.filter((d) => d.status === 'complete')) {
      const id = domain.taskId;
      if (id === 'characters' || id === 'factions') {
        const cards = assignEntityIds(merged[id], id);
        const fileName = id === 'characters' ? characterFileName : entityFileName;
        for (const card of cards) await add(`${id}/${fileName(card.id)}`, JSON.stringify({ schemaVersion: 1, ...card }, null, 2));
        result[id] = cards.length;
      } else if (id === 'world') {
        const world = normalizeWorld(merged.world), lore = worldLore(world);
        if (lore.trim() || world.places.length || world.isFanwork !== null || world.referencedWorks.length || Object.keys(world._analysisCandidates || {}).length) {
          // Review can resolve initially empty conflicting fields. Freeze both
          // derived resources now, so that decision cannot silently rebase them.
          await add('world/lore.md', lore);
          // Location proposals live in meta; only approved changes project to this file.
          const places = await snapshot(stagingDir, 'world/places.json');
          changes.push({ ...places, after: places.before });
          await add('world/meta.json', JSON.stringify(world, null, 2));
        }
        result.lore = lore.length;
      } else if (id === 'timeline') {
        const events = merged.timeline.map((event, index) => require('../store/novelData').normalizeTimelineEvent({ ...event, id: `import-event-${index + 1}` }));
        if (events.length) await add('timeline/events.jsonl', events.map((e) => JSON.stringify(e)).join('\n') + '\n');
        result.timeline = events.length;
      } else {
        const content = merged[id] || '';
        await add(id === 'style' ? 'style/memory.md' : 'outlines/outline.md', content); result[id] = id==='style'?require('./styleProfile').readProfile(content).body.length:content.length;
      }
    }
    assertNotAborted(pending.abortSignal);
    const plan = { id: `analysis-${Date.now()}`, state: 'prepared', changes };
    const file = path.join(stagingDir, '.mana', 'analysis-commit.json');
    const reviews = require('./reviewRecords');
    const analysisMarkdown = Object.fromEntries(parsed.filter(r => r.status === 'complete' && ['outline', 'style'].includes(r.taskId)).map(r => {
      const checked = require('./fieldEvidence').checkFieldEvidence(r.evidence, sourceText);
      return [r.taskId === 'style' ? 'style/memory.md' : 'outlines/outline.md', {
        ...checked, sourceFile, authorConstraints: r.authorConstraints || [],
        citations: checked.citations.map(c => ({ ...c, sourceStart: c.quoteExists ? c.sourceStart ?? sourceText.indexOf(c.quote) : null })),
      }];
    }));
    const fields = reviews.fieldsForChanges(changes, { analysisMarkdown });
    await storage.transaction(stagingDir, async () => {
    if (fields.length) {
      const review = await reviews.create(stagingDir, { kind: 'analysis', fields, plan, sourceAssessments: parsed.filter(r => r.status === 'complete').map(r => ({ domain: r.taskId, ...r.verification })) });
      result.reviewId = review.id; result.reviewState = 'review'; result.status = 'partial';
    }
    // Persist resumable intent before the first target write. No new baseline on resume.
    await writeJson(file, plan);
    await writeJson(path.join(stagingDir, '.mana', 'analysis-summary.json'), result);
    if (!result.reviewId) {
      result.receipt = await commitPlan(stagingDir, plan, () => writeJson(file, plan));
      await writeJson(path.join(stagingDir, '.mana', 'analysis-summary.json'), result);
    }
    });
    return result;
  } finally { _pending.delete(stagingDir); }
}

function _cleanAnalysisMarkdown(text) { return String(text || '').trim(); }

function _parseJsonArray(raw) {
  if (!raw) {
    console.error('[analyzer] _parseJsonArray: raw is empty');
    return [];
  }
  console.error('[analyzer] _parseJsonArray raw start:', raw.slice(0, 200));
  // Remove markdown code fences
  let cleaned = raw.replace(/```(?:json)?\s*/gi, '').replace(/```\s*$/g, '').trim();
  // If there's text before the JSON array, strip it (reset bracket index after slice)
  let bracket = cleaned.indexOf('[');
  if (bracket > 0) { cleaned = cleaned.slice(bracket); bracket = 0; }
  // Try direct parse
  try { const p = JSON.parse(cleaned); if (Array.isArray(p)) return p; } catch { /* fallback */ }
  // Try slicing to the last ] (handles trailing text)
  const e = cleaned.lastIndexOf(']');
  if (e > 0) {
    try { const p = JSON.parse(cleaned.slice(0, e + 1)); if (Array.isArray(p)) return p; } catch { /* ignore */ }
  }
  // Try wrapping in [] if model returned individual objects
  try { const p = JSON.parse('[' + cleaned + ']'); if (Array.isArray(p)) return p; } catch { /* ignore */ }
  // Try parsing as object and finding an array value (model might wrap: {"characters": [...]})
  try { const obj = JSON.parse(cleaned); if (typeof obj === 'object') { for (const v of Object.values(obj)) { if (Array.isArray(v)) return v; } } } catch { /* ignore */ }
  // Handle TRUNCATED JSON — the model output was cut off mid-object.
  // Extract each complete {…} object by scanning for balanced braces.
  console.error('[analyzer] _parseJsonArray attempting truncated JSON recovery...');
  const recovered = [];
  let depth = 0, objStart = -1, inString = false, escaped = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && objStart >= 0) {
        try {
          const obj = JSON.parse(cleaned.slice(objStart, i + 1));
          if (typeof obj === 'object' && !Array.isArray(obj)) recovered.push(obj);
        } catch { /* skip malformed object */ }
        objStart = -1;
      }
    }
  }
  if (recovered.length > 0) {
    console.error('[analyzer] recovered', recovered.length, 'objects from truncated JSON');
    return recovered;
  }
  console.error('[analyzer] _parseJsonArray FAILED for:', cleaned.slice(0, 300));
  return [];
}

function _parseJson(raw) {
  if (!raw) return null;
  let cleaned = raw.replace(/```(?:json)?\s*/gi, '').replace(/```\s*$/g, '').trim();
  let brace = cleaned.indexOf('{');
  if (brace > 0) { cleaned = cleaned.slice(brace); brace = 0; }
  try { return JSON.parse(cleaned); } catch { /* fallback */ }
  const e = cleaned.lastIndexOf('}');
  if (e > 0) try { return JSON.parse(cleaned.slice(0, e + 1)); } catch { /* ignore */ }
  return null;
}

async function extractCharacters(text, { existingCharacters = [] } = {}) {
  if (!text || text.length < 50) throw new Error('小说正文不足，无法安全重新生成角色');
  const { provider, tier } = await nativeProvider.createNativeCodexProvider();
  const source = existingCharacters.length ? `${text}\n\n【当前已保存角色资料；用于身份对应，保留作者限制、有效资料及原有依据】\n${JSON.stringify(existingCharacters, null, 2)}` : text;
  const response = await _runAnalysis({ provider, tier, task: TASK_DEFS.find(task => task.id === 'characters'), source });
  const parsed = parseTaskResult(response);
  if (parsed.status !== 'complete') throw new Error(`角色提取未完整完成：${parsed.error}`);
  const characters = assignEntityIds(parsed.value.map(item => attachEvidence({ ...item, _importAuthorConstraints: response.authorConstraints || [], _importVerification: response.verification }, source)), 'character');
  if (!characters.length) throw new Error('未提取到有效角色，保留现有角色卡');
  return characters;
}

module.exports = {
  startAnalyses,
  finalizeAnalyses,
  extractCharacters,
  _internal: { parseTaskResult, _cleanAnalysisMarkdown },
};
