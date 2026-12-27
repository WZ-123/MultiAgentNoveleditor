'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ImportRunStore } = require('./importRunStore');
const state = require('./importState');
const work = require('./importWork');
const analysisTasks = require('../../domain/importAnalysisTasks.json');
const { paths } = require('../store/paths');
const { publishCompletedImport } = require('../events/importCompletion');
const { trustedFingerprint } = require('./sourceFingerprint');
const TERMINAL = state.TERMINAL;
const errorWithCode = state.error;
class ImportSagaService {
  constructor(options = {}) {
    this.store = options.store || new ImportRunStore(options.storeOptions);
    this.fileParser = options.fileParser || require('./fileParser');
    this.staging = options.staging || require('./stagingStorage');
    this.analyzer = options.analyzer || require('./analysisJobs');
    this.merge = options.merge || require('./mergeSessions');
    this.novels = options.novels || require('../store/novels');
    this.stagingRoot = options.stagingRoot || path.join(paths().root, 'import-staging');
    this.deadlines = { parse: 60000, analyze: 3600000, promote: 120000, ...(options.deadlines || {}) };
    this.controllers = new Map(); this.analysisTimers = new Map();
  }
  _snapshot(r) { return state.snapshot(r); }
  async _command(id, command, payload, options) { return this._snapshot(await this.store.command(id, command, payload, options)); }
  async _fail(run, error) {
    if (error.code === 'stale_import_operation') return this.get(run.runId);
    const latest = await this.store.get(run.runId);
    const fence = run.work?.token ? { token: run.work.token } : latest.commitDecision?.id === run.mergeSessionId ? { decisionId: run.mergeSessionId } : { expectedRevision: run.revision };
    try { return await this._command(run.runId, 'fail', { error: { code: error.code, message: error.message || String(error), name: error.name, retryable: error.retryable, ...(error.recovery ? { recovery: error.recovery } : {}) } }, fence); }
    catch (e) { if (e.code === 'stale_import_operation') return this.get(run.runId); throw e; }
  }
  async _deadline(id, phase, fn) {
    const controller = new AbortController(); this.controllers.set(id, controller);
    let reject; const aborted = new Promise((_, r) => { reject = r; }); aborted.catch(() => {});
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    const timer = setTimeout(() => controller.abort(errorWithCode(`${phase} deadline exceeded`, 'import_timeout', true)), this.deadlines[phase]);
    try { const pending = Promise.resolve().then(() => fn(controller.signal)); return await (phase === 'promote' ? pending : Promise.race([pending, aborted])); }
    finally { clearTimeout(timer); this.controllers.delete(id); }
  }
  async start(input = {}) {
    const sourceFiles = [...(input.filePaths || input.sourceFiles || [])];
    if (!sourceFiles.length && !input.parsed) throw errorWithCode('import source files are required', 'invalid_import_input');
    const preview = input.parsed && {
      chapters: input.parsed.chapters || [],
      metadata: { ...input.parsed.metadata, ...input.metadata }
    };
    const inputFingerprint = sourceFiles.length
      ? (preview ? trustedFingerprint(sourceFiles, preview) : '')
      : input.inputFingerprint;
    const runId = `import-run-${randomUUID()}`, token = randomUUID();
    const release = await work.acquire(this.store, runId, token);
    let run;
    try { run = await this.store.create({ runId, work: { kind: 'parse', token, generation: 1 }, request: { parsed: input.parsed || null, metadata: input.metadata || {} }, sourceFiles, targetNovelId: input.targetNovelId, target: input.target, inputFingerprint }); }
    catch (e) { await release(); throw e; }
    return this._sourceWork(run, input, release);
  }
  async _sourceWork(run, input = {}, release) {
    release ||= await work.acquire(this.store, run.runId, run.work.token);
    const job = { token: run.work.token, stop: async () => { this.controllers.get(run.runId)?.abort(errorWithCode('import cancelled', 'cancelled')); await release(); } };
    work.jobs.set(work.key(this.store, run.runId), job);
    const pending = (async () => {
      try {
        if (run.state === 'picked') {
          let parsed = input.parsed || run.request?.parsed;
          const fresh = !parsed;
          if (fresh) {
            parsed = await this._deadline(run.runId, 'parse', () => this.fileParser.parseNovelFiles(run.sourceFiles));
          }
          parsed = { chapters: parsed.chapters || [], metadata: { ...parsed.metadata, ...run.request?.metadata } };
          const fingerprint = fresh
            ? (run.sourceFiles.length ? trustedFingerprint(run.sourceFiles, parsed) : '')
            : (run.inputFingerprint || '');
          run = await this.store.command(run.runId, 'parsed', { parsed, fingerprint }, { token: run.work.token });
        }
        const staged = await this.staging.createStagingProject({ runId: run.runId, sourceFiles: run.sourceFiles, chapters: run.parsed.chapters, metadata: run.parsed.metadata, targetNovelId: run.targetNovelId, inputFingerprint: run.inputFingerprint });
        return await this._command(run.runId, 'staged', staged, { token: run.work.token });
      } catch (e) { return this._fail(run, e); } finally { await release(); }
    })();
    job.finish = () => pending;
    return pending;
  }

  async get(id) {
    let run = await this.store.get(id) || await this.store.findByImportId(id);
    if (!run) {
      const staged = await this.staging.getStagingProject(id);
      if (!staged) throw errorWithCode('staging project is missing', 'staging_missing', true);
      const owner = staged.novelMeta?.importMeta?.runId;
      if (owner) {
        const bound = await this.store.get(owner);
        if (bound?.importId && bound.importId !== id) throw errorWithCode('暂存目录与运行身份不一致', 'recovery_required', true);
        if (bound) return this._snapshot(bound);
      }
      run = await this.store.create({ legacy: true, importId: id, state: staged.characters?.length || staged.outline || staged.world?.lore ? 'review' : 'staged', sourceFiles: staged.novelMeta?.importMeta?.sourceFiles || [], targetNovelId: staged.novelMeta?.importMeta?.targetNovelId });
    }
    return this._snapshot(run);
  }
  async _writable(id) {
    const run = await this.get(id);
    if (run.schemaVersion >= 2) return run;
    const operation = run.importId && this.staging.executePromotion ? await require('./promotionTransactions').savedOperation(run.importId) : null;
    const mergeDecision = run.importId && this.merge.legacyDecision ? await this.merge.legacyDecision(run.importId) : null;
    return this._command(run.runId, 'adoptLegacy', { operation, mergeDecision }, { expectedRevision: run.revision });
  }
  async resume(id, onProgress) {
    let run = await this._writable(id);
    if (TERMINAL.has(run.state)) return publishCompletedImport(run);
    if (['interrupted', 'failed', 'recovery_required'].includes(run.state)) run = await this._command(run.runId, 'recover', {}, { expectedRevision: run.revision });
    if (run.commitDecision || run.state === 'promoting') return this.finalize(run.runId);
    if (run.state === 'picked' || run.state === 'parsed') {
      const job = work.local(this.store, run);
      if (job) return job.finish();
      if (await work.alive(this.store, run.work)) return run;
      const token = randomUUID(), release = await work.acquire(this.store, run.runId, token);
      try { run = await this.store.command(run.runId, 'restartSource', { token, kind: 'parse' }, { expectedRevision: run.revision }); }
      catch (e) { await release(); throw e; }
      return this._sourceWork(run, {}, release);
    }
    if (run.state === 'staged') return this._beginAnalysis(run);
    if (run.state === 'analyzing') {
      const job = work.local(this.store, run);
      if (job) {
        if (!onProgress || !job.observe) return job.finish();
        const stop = job.observe(onProgress);
        try { return await job.finish(); } finally { stop(); }
      }
      if (await work.alive(this.store, run.work)) return run;
      run = await this._command(run.runId, 'analysisLost', {}, { expectedRevision: run.revision });
      return this.resume(run.runId, onProgress);
    }
    return run;
  }
  async _beginAnalysis(run) {
    const restart = run.checkpoints?.at(-1)?.explicitAnalysisRestart === true;
    const forceDomains=run.checkpoints?.at(-1)?.forceDomains,reviewFeedback=run.checkpoints?.at(-1)?.reviewFeedback;
    if (!await this.staging.getStagingProject(run.importId)) return this._fail(run, errorWithCode('staging project is missing', 'staging_missing', true));
    const token = randomUUID(), controller = new AbortController();
    const release = await work.acquire(this.store, run.runId, token);
    const cleanup = async () => { clearTimeout(job.timer); this.analysisTimers.delete(run.runId); this.controllers.delete(run.runId); await release(); };
    const job = { token, controller, finish: null, timer: null, failure: null };
    const latest = new Map();
    const observers = new Set();
    job.observe = (listener) => {
      const notify = (item) => {
        try { listener(item); } catch { /* Observing progress cannot change the durable run. */ }
      };
      for (const item of latest.values()) notify(item);
      observers.add(notify);
      return () => observers.delete(notify);
    };
    const onProgress = ({ taskId, status }) => {
      if (!analysisTasks.some(task => task.id === taskId) || !['running', 'done', 'error'].includes(status)) return;
      const item = { taskId, status };
      latest.set(taskId, item);
      for (const listener of observers) listener(item);
    };
    // The deadline belongs to analyzer work, not caller polling or durable
    // acknowledgement. Collect eagerly; publish review only through finish().
    let acknowledge, rejectAcknowledgement;
    job.acknowledged = new Promise((resolve, reject) => { acknowledge = resolve; rejectAcknowledgement = reject; });
    job.acknowledged.catch(() => {});
    let rejectAborted;
    const aborted = new Promise((_, reject) => { rejectAborted = reject; });
    aborted.catch(() => {});
    controller.signal.addEventListener('abort', () => rejectAborted(controller.signal.reason), { once: true });
    try {
      run = await this.store.command(run.runId, 'beginAnalysis', { token, ownerPid: process.pid }, { expectedRevision: run.revision });
      const stagingDir = path.join(this.stagingRoot, run.importId);
      let finishing;
      job.finish = () => finishing ||= (async () => {
        try {
          await job.acknowledged;
          const result = await job.result;
          if (controller.signal.aborted) throw controller.signal.reason;
          return await this._command(run.runId, 'analysisComplete', result, { token });
        } catch (e) { return job.failure ? await job.failure : await this._fail(run, e); }
        finally { await cleanup(); }
      })();
      job.stop = async () => { controller.abort(errorWithCode('import cancelled', 'cancelled')); await cleanup(); };
      work.jobs.set(work.key(this.store, run.runId), job); this.controllers.set(run.runId, controller);
      const startedAt = performance.now();
      const expire = () => {
        job.failure ||= (async () => {
          controller.abort(errorWithCode('analyze deadline exceeded', 'import_timeout', true));
          try { return await this._fail(run, controller.signal.reason); } finally { await cleanup(); }
        })();
        job.failure.catch(() => {});
      };
      job.timer = setTimeout(expire, this.deadlines.analyze);
      this.analysisTimers.set(run.runId, job.timer);
      job.started = Promise.resolve().then(() => this.analyzer.startAnalyses(stagingDir, {
        abortSignal: controller.signal, restart, forceDomains, reviewFeedback, onProgress,
      }));
      const collecting = job.started.then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return this.analyzer.finalizeAnalyses(stagingDir);
      }).then((result) => {
        // A synchronous parser/merge can delay timer delivery. Settlement must
        // also check elapsed work before clearing the timer or publishing it.
        if (performance.now() - startedAt >= this.deadlines.analyze) {
          expire(); throw controller.signal.reason;
        }
        return result;
      });
      job.result = Promise.race([collecting, aborted]).finally(() => {
        clearTimeout(job.timer); this.analysisTimers.delete(run.runId);
      });
      job.result.catch(() => {});
      const started = await Promise.race([job.started, aborted]);
      const snapshot = await this._command(run.runId, 'analysisStarted', { ...started, startedAt: new Date().toISOString() }, { token });
      acknowledge();
      return snapshot;
    } catch (e) {
      rejectAcknowledgement(e);
      await cleanup();
      return job.failure ? await job.failure : this._fail(run, e);
    }
  }

  async analyzeImport(id, {forceDomains,reviewFeedback}={}) {
    if(forceDomains!==undefined&&(!Array.isArray(forceDomains)||forceDomains.some(id=>!analysisTasks.some(task=>task.id===id))))throw errorWithCode('无效的重分析类别','invalid_analysis_domains');
    if(reviewFeedback!==undefined&&(typeof reviewFeedback!=='string'||reviewFeedback.length>4000))throw errorWithCode('无效的核对问题','invalid_analysis_feedback');
    let run = await this._writable(id);
    if (run.state === 'analyzing' || run.state === 'review' || forceDomains?.length) {
      const job = work.jobs.get(work.key(this.store, run.runId));
      if (!job && await work.alive(this.store, run.work)) throw errorWithCode('分析正由另一所有者执行', 'import_worker_busy', true);
      await job?.stop?.();
      run = await this._command(run.runId, 'restartAnalysis', {forceDomains,reviewFeedback}, { expectedRevision: run.revision });
    }
    const result = await this.resume(run.runId);
    if (result.state !== 'analyzing') throw errorWithCode(result.error?.message || '分析未启动', result.error?.code || 'invalid_import_state', result.retryable);
    return { ...result.analysis, importRun: result };
  }
  async finishAnalysisImport(id) {
    const run = await this.resume(id);
    if (run.state !== 'review') throw errorWithCode(run.error?.message || '分析未完成，请等待当前所有者', run.error?.code || 'import_worker_busy', true);
    return run.analysisResult;
  }
  async cancel(id) {
    const run = await this._writable(id);
    const current = await this._command(run.runId, 'cancel');
    this.controllers.get(run.runId)?.abort(errorWithCode('import cancelled', 'cancelled'));
    await work.jobs.get(work.key(this.store, run.runId))?.stop?.();
    // Notification is a projection for observers, never an authorization source.
    if (current.importId && this.staging.recordCancelRequest) await this.staging.recordCancelRequest(current.importId);
    if (current.commitDecision && current.state !== 'completed') return this.finalize(current.runId);
    if (current.state === 'cancelled' && current.importId && this.staging.cleanupPromotion) await this.staging.cleanupPromotion(current.importId);
    return this.get(current.runId);
  }
  async promoteImport(id, options = {}) {
    let run = await this._writable(id);
    if (options.abortSignal?.aborted) { await this.cancel(run.runId); throw options.abortSignal.reason || errorWithCode('cancelled', 'cancelled'); }
    let cancellation;
    const onAbort = () => { cancellation = this.cancel(run.runId); cancellation.catch(() => {}); };
    options.abortSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (['failed', 'interrupted'].includes(run.state)) run = await this._command(run.runId, 'recover');
      if (run.state === 'staged') run = await this._command(run.runId, 'legacyReview', {}, { expectedRevision: run.revision });
      let result = await this.finalize(run.runId, { target: { dir: options.dir, title: options.title } });
      if (cancellation) result = await cancellation;
      if (result.state !== 'completed') throw errorWithCode(result.error?.message || '导入已取消', result.state === 'cancelled' ? 'cancelled' : result.error?.code, result.retryable);
      return result.result;
    } finally { options.abortSignal?.removeEventListener('abort', onAbort); }
  }
  async createMerge(id, novelId, options = {}) {
    let run = await this._writable(id);
    if (options.legacy && run.state === 'staged') run = await this._command(run.runId, 'legacyReview', {}, { expectedRevision: run.revision });
    state.guard(run, 'mergePrepared');
    if ((await require('./reviewRecords').list(path.join(this.stagingRoot, run.importId))).length) throw errorWithCode('请完成候选事实审阅', 'unresolved_facts', true);
    const target = await this.novels.pathsFor(novelId);
    if (options.novelDir && path.resolve(options.novelDir) !== path.resolve(target.root)) throw errorWithCode('import merge target mismatch', 'import_target_mismatch');
    const prepare = this.merge.prepareSession || this.merge.createMergeSession;
    const session = await prepare(path.join(this.stagingRoot, run.importId), novelId, target.root, { sharedCharacters: options.sharedCharacters, boundId: run.mergeSessionId });
    await this._command(run.runId, 'mergePrepared', { novelId, sessionId: session.sessionId, summary: session.summary, targetDir: require('../store/projectTransactions').canonicalRoot(target.root) }, { expectedRevision: run.revision });
    return session;
  }
  _assertSessionBinding(run, sessionId) {
    if (run.mergeSessionId !== sessionId) throw errorWithCode('merge session is not bound to this run', 'import_target_mismatch');
  }
  async _sessionRun(sessionId) {
    const session = await this.merge.getMergeSession(sessionId);
    if (!session) throw errorWithCode('merge session missing', 'merge_session_missing');
    let run = await this.get(session.stagingId);
    const legacy = run.schemaVersion < 2;
    if (legacy) run = await this._writable(run.runId);
    if (!run.mergeSessionId && legacy && !TERMINAL.has(run.state)) {
      await this.createMerge(run.runId, session.novelId, { legacy: true }); run = await this.get(run.runId);
    }
    if (run.targetNovelId && run.targetNovelId !== session.novelId) throw errorWithCode('merge target mismatch', 'import_target_mismatch');
    this._assertSessionBinding(run, session.id);
    return { run, session };
  }
  async finalizeSession(sessionId) {
    const { run, session } = await this._sessionRun(sessionId);
    let snapshot = run;
    if (['failed', 'interrupted'].includes(run.state)) snapshot = await this._command(run.runId, 'recover', {}, { expectedRevision: run.revision });
    snapshot = await this.finalize(snapshot.runId, { expectedSessionId: session.id });
    if (snapshot.state !== 'completed') throw errorWithCode(snapshot.error?.message || 'merge incomplete', snapshot.error?.code || 'invalid_import_state', snapshot.retryable);
    return snapshot.result?.receipt || snapshot.checkpoints.findLast((c) => c.mergeReceipt)?.mergeReceipt;
  }
  async resolveConflict(id, input = {}) {
    const run = await this.get(id);
    if (!run.mergeSessionId) throw errorWithCode('merge session is not ready', 'unresolved_conflicts', true);
    return this._command(run.runId, 'mergeChanged', {}, { effectRoot: this.merge.materialRoot?.(), effect: async (current) => {
      if (input.expectedSessionId !== undefined) this._assertSessionBinding(current, input.expectedSessionId);
      await (this.merge.applyDecision || this.merge.resolveConflict)(current.mergeSessionId, input.itemId, input.decision, input);
      return { summary: await this.merge.getMergeSummary(current.mergeSessionId) };
    } });
  }
  async resolveSession(sessionId, itemId, decision, options = {}) {
    const { run, session } = await this._sessionRun(sessionId);
    await this.resolveConflict(run.runId, { itemId, decision, ...options, expectedSessionId: session.id });
    return (await this.merge.getMergeSession(sessionId, options)).items.find((item) => item.id === itemId);
  }
  async resetSession(sessionId, itemId) {
    const { run, session } = await this._sessionRun(sessionId);
    return this._command(run.runId, 'mergeChanged', {}, { effectRoot: this.merge.materialRoot?.(), effect: async (current) => {
      this._assertSessionBinding(current, session.id);
      await this.merge.resetChoices(session.id, itemId);
      return { summary: await this.merge.getMergeSummary(session.id) };
    } });
  }
  async reviewImport(id, reviewId, action, input) {
    let run = await this._writable(id);
    const root = path.join(this.stagingRoot, run.importId), reviews = require('./reviewRecords');
    const review = await reviews.get(root, reviewId);
    if (review.state === 'committed' && action === 'finish') return review;
    if (run.state === 'staged') run = await this._command(run.runId, 'legacyReview', {}, { expectedRevision: run.revision });
    let result;
    await this._command(run.runId, 'reviewChanged', {}, { effectRoot: root, effect: async () => {
      result = action === 'decide' ? await reviews.decide(root, reviewId, input) : await reviews.finish(root, reviewId, input);
      return {};
    } });
    return result;
  }
  async finalize(id, input = {}) {
    let run = await this._writable(id);
    if (input.expectedSessionId !== undefined) this._assertSessionBinding(run, input.expectedSessionId);
    if (run.state === 'completed') return publishCompletedImport(run);
    if (!['review', 'merging', 'promoting'].includes(run.state)) throw errorWithCode('import must be reviewed before finalize', 'invalid_import_state');
    if ((await require('./reviewRecords').list(path.join(this.stagingRoot, run.importId))).length) throw errorWithCode('请完成候选事实审阅后再提交', 'unresolved_facts', true);
    try {
      if (run.targetNovelId) {
        if (!run.mergeSessionId) { await this.createMerge(run.runId, run.targetNovelId); run = await this.get(run.runId); }
        const decide = async (decision) => this.store.command(run.runId, 'decideCommit', decision, run.commitDecision ? {} : { expectedRevision: run.revision });
        let receipt;
        if (this.merge.executeMerge) receipt = await this.merge.executeMerge(run.mergeSessionId, { target: { id: run.targetNovelId, importId: run.importId, root: run.mergeTargetDir }, read: () => this.store.get(run.runId), decide, stale: async (session, error) => this.store.command(run.runId, 'mergeChanged', { error: { code: error.code, message: error.message, phase: 'merging' } }, { expectedRevision: run.revision, effectRoot: this.merge.materialRoot(), effect: async () => { await this.merge.saveMaterial(session); return { summary: await this.merge.getMergeSummary(session.id) }; } }) });
        else { const summary = await this.merge.getMergeSummary(run.mergeSessionId); if (summary.pending || summary.disputed) throw errorWithCode('all conflicts require decisions', 'unresolved_conflicts', true); await decide({ id: run.mergeSessionId, kind: 'merge', sessionId: run.mergeSessionId, novelId: run.targetNovelId, importId: run.importId, targetDir: run.mergeTargetDir }); receipt = await this.merge.finalizeMerge(run.mergeSessionId); }
        return publishCompletedImport(await this._command(run.runId, 'completed', { decisionId: run.mergeSessionId, result: { id: run.targetNovelId, receipt }, mergeReceipt: receipt }));
      }
      run = await this.store.command(run.runId, 'beginPromotion', { target: input.target });
      const authority = { read: () => this.store.get(run.runId), decide: (operation) => this.store.command(run.runId, 'decideCommit', { id: operation.operationId, kind: 'promotion', operation }, run.commitDecision ? {} : { token: run.work.token }) };
      const result = await this._deadline(run.runId, 'promote', async (abortSignal) => {
        if (this.staging.executePromotion) return this.staging.executePromotion(run.importId, { ...(input.target || run.target || {}), abortSignal }, authority);
        await this.store.command(run.runId, 'decideCommit', { id: run.runId, kind: 'promotion' }, { token: run.work.token });
        return this.staging.promoteToNovel(run.importId, { ...(input.target || run.target || {}), abortSignal });
      });
      const current = await this.store.get(run.runId);
      return publishCompletedImport(await this._command(run.runId, 'completed', { decisionId: current.commitDecision.id, result }));
    } catch (e) { const result = await this._fail(run, e); if (e.invalidRecord) throw e; return result; }
  }
}
module.exports = { ImportSagaService, TERMINAL, errorWithCode };
