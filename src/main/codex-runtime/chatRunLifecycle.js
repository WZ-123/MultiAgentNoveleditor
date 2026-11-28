'use strict';

const { cloneJson: clone } = require('../../domain/json.mjs');
const chatRuns = require('../store/chatRuns');
const chatHistory = require('../store/chatHistory');
const novels = require('../store/novels');
const { saveProgress } = require('./writingProgress');
const TERMINAL = new Set(['completed', 'failed', 'interrupted']);
function presentRecord(service, record) {
  const snapshot = clone(record || null);
  // A terminal journal write precedes releasing the host reservation. During
  // that interval clients must keep controls locked, even after a history event.
  if (snapshot && TERMINAL.has(snapshot.status) && service.threadRuns.get(String(snapshot.conversationId)) === snapshot.runId) snapshot.status = 'finalizing';
  return snapshot;
}

module.exports = {
  async _recoverRuns() {
    if (!this.recoveryPromise) this.recoveryPromise = (async () => {
      for (const record of await chatRuns.list()) {
        const history = record.persistence === 'chat' ? await chatHistory.getThread(record.conversationId) : null;
        if (record.persistence === 'chat' && !history?.messages?.some(item => item.id === record.userMessageId)) record.messageStored = false;
        if (!TERMINAL.has(record.status)) {
          record.status = 'interrupted';
          record.error = '上次运行已停止，恢复到最后保存的检查点';
          record.confirmation = null;
          if(record.roleplay){record.roleplay={...record.roleplay,status:'interrupted',canContinue:true};}
          if(record.userRejection) {
            record.text='本次差异已拒绝，未保存。'+((record.savedResources||[]).length?'此前已保存的修改仍保留。':'正文保持不变。')+'可以继续提出修改意见。';
            if(record.persistence==='chat')await chatHistory.updateCodexBinding(record.conversationId,null);
          }
          record.generation = Number(record.generation || 0) + 1;
          if(record.preparationStage) {
            record.preparationStage={...record.preparationStage,phase:'interrupted',revision:record.preparationStage.revision+1,error:{code:'host_restarted',message:'上次阶段已停止，保留候选；原批准不可恢复'}};
          }
          record.version++;
          record.updatedAt = new Date().toISOString();
          // Retain host commit evidence, never replay an old approval or patch.
          const entry = record.novelId ? await novels.getNovelById(record.novelId).catch(() => null) : null;
          record.taskResult = await this._evaluateTaskResult({ entry, taskConstraints: record.taskConstraints || record.taskResult?.constraints,
            committedResources: record.savedResources || [], items: record.items || [], interruptionRequested: true,
            preparationStage:record.preparationStage, memoryBaselines:record.memoryBaselines, memoryBaselinesAvailable:record.memoryBaselinesAvailable,
            continuedFromRunId: record.continuedFromRunId, reusedSavedResources: record.reusedSavedResources || record.taskResult?.reusedSavedResources || [] }, false);
          record.taskResult.execution.status = 'interrupted';
          if (record.progress) {
            record.progress = { ...record.progress, phase: 'interrupted', goalStatus: 'interrupted', updatedAt: record.updatedAt };
            await saveProgress(record.progress);
          }
          await this._persistRecord(record);
        } else if (record.messageStored) {
          // The journal may have reached disk just before the history write failed.
          // Do not rewrite old history or overwrite a user's later history edits.
          const message = history?.messages.find(item => item.runtimeTaskRunId === record.runId);
          if (!message || message.isStreaming || Number(message.execution?.version || 0) < record.version) await this._persistRecord(record);
        }
        if (!this.runRecords.has(record.runId)) this.runRecords.set(record.runId, record);
      }
    })();
    return this.recoveryPromise;
  },
  _captureRun(runId) {
    const record = this.runRecords.get(runId);
    const run = this.activeRuns.get(runId);
    if (!record) return null;
    if (run) Object.assign(record, {
      threadId: run.threadId, turnId: run.turnId, taskId:run.taskId,continuedFromRunId:run.continuedFromRunId||null,text: run.text || '', items: clone(run.items || []),
      taskConstraints: clone(run.taskConstraints), selectedSkillName:run.selectedSkillName||null, executionMode:run.executionMode||'ordinary',roleplay:clone(run.roleplay||null),roleplayCandidateRevision:run.roleplayCandidateRevision||null,
      requestText:run.requestText || '',taskRequestText:run.taskRequestText || run.requestText || '',
      reviewFindings: clone(run.reviewFindings || []),
      activityText: run.activityText || '',workflow:clone(run.workflow||null),candidateReview:clone(run.candidateReview||null),candidateReviews:clone(run.candidateReviews||[]),userRejection:clone(run.userRejection||null),
      savedResources: clone(run.committedResources || []), progress: clone(run.progress || null),
      reusedSavedResources: clone(run.reusedSavedResources || []),
      workspaceRoot: run.workspace?.root || null,
      memoryBaselines: clone(run.memoryBaselines || {}),
      memoryBaselinesAvailable: run.memoryBaselinesAvailable,
      reviewSubmission: clone(run.reviewSubmission || null),
      narrativeReview: clone(run.narrativeReview || null),
      pendingNativeCommits: clone(run.pendingNativeCommits || []),
      ...(run.preparationStage ? {preparationStage:clone(run.preparationStage)} : {}),
      preparationHistory:clone(run.preparationHistory||[]),
    });
    record.updatedAt = new Date().toISOString();
    return record;
  },
  _emitEvent(event) {
    const record = event.runId && this._captureRun(event.runId);
    if (record) {
      record.version++;
      if (event.type === 'confirmation_requested') {
        record.status = 'waiting-approval'; record.confirmation = clone(event);
      } else if (event.type === 'turn_started' && record.status === 'starting') record.status = 'running';
      event = { ...event, novelId: record.novelId, version: record.version, runState: clone(record) };
    }
    return this.emit('event', event);
  },
  async _persistRecord(record) {
    const snapshot = clone(record);
    await chatRuns.save(snapshot);
    if (snapshot.persistence === 'chat' && snapshot.messageStored) {
      await chatHistory.saveRunMessage(snapshot.conversationId, {
        id: `run-message-${snapshot.runId}`, parentId: snapshot.userMessageId,
        runtimeTaskRunId: snapshot.runId, role: 'assistant', text: snapshot.text || '',
        timestamp: Date.parse(snapshot.startedAt), codexTurnId: snapshot.turnId || null,
        isStreaming: !TERMINAL.has(snapshot.status), toolCalls: snapshot.items || [],
        execution: { status: snapshot.status, version: snapshot.version, error: snapshot.error || null,modelId:snapshot.modelId,reasoningEffort:snapshot.reasoningEffort,
          ...(snapshot.preparationStage?.resultOrigin?{resultOrigin:snapshot.preparationStage.resultOrigin}:{}),
          executionMode:snapshot.executionMode||'ordinary',roleplay:snapshot.roleplay||null,
          activityText: snapshot.activityText || '',workflow:snapshot.workflow||null,candidateReview:snapshot.candidateReview||null,candidateReviews:snapshot.candidateReviews||[],userRejection:snapshot.userRejection||null,
          savedResources: snapshot.savedResources || [], taskResult: snapshot.taskResult || null },
      });
    }
  },
  async _checkpointRun(runId) {
    const active=this.activeRuns.get(runId);
    if(active&&this._syncDeclaredRequirements)await this._syncDeclaredRequirements(active);
    const record = this._captureRun(runId);
    if (record) await this._persistRecord(record);
  },
  _scheduleCheckpoint(runId) {
    if (this.checkpointTimers.has(runId)) return;
    const timer = setTimeout(() => {
      this.checkpointTimers.delete(runId);
      this._checkpointRun(runId).catch(error => {
        const record = this.runRecords.get(runId);
        if (record) record.checkpointError = error.message;
        this._emitEvent({ type: 'checkpoint_failed', runId, conversationId: record?.conversationId, error: error.message });
      });
    }, 2000);
    timer.unref?.();
    this.checkpointTimers.set(runId, timer);
  },
  async getRunState({ runId } = {}) {
    await this._recoverRuns();
    return presentRecord(this, await this._refreshEndingRecord(this._captureRun(String(runId))));
  },
  async _refreshEndingRecord(record) {
    if (!record || this.activeRuns.has(record.runId)) return record;
    if (await require('./taskCompletion').refreshPersistedEnding(record)) {
      record.version++;
      record.updatedAt = new Date().toISOString();
      if (record.progress && record.status === 'completed') {
        record.progress = { ...record.progress, goalStatus: record.taskResult.goalStatus,
          phase: record.taskResult.goalStatus === 'completed' ? 'completed' : record.taskResult.goalStatus === 'awaiting-review' ? 'awaiting-review' : 'goal-incomplete', updatedAt: record.updatedAt };
        await saveProgress(record.progress, { expectedRunId: record.runId });
      }
      await this._persistRecord(record);
    }
    return record;
  },
  async getConversationState({ conversationId } = {}) {
    await this._recoverRuns();
    const history = await chatHistory.getThread(String(conversationId));
    if (!history) throw new Error('对话不存在');
    const active = this.threadRuns.get(String(conversationId));
    const branchRuns = new Set(chatHistory.getBranch(history).map(message => message.runtimeTaskRunId).filter(Boolean));
    const run = active ? this._captureRun(active) : [...this.runRecords.values()]
      .filter(item => item.conversationId === conversationId && String(item.novelId || '') === String(history.novelId || '') && branchRuns.has(item.runId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    const selected = presentRecord(this, await this._refreshEndingRecord(run));
    if (selected && require('./taskContinuation').requestEdited(chatHistory.getBranch(history), selected)) selected.historyRequestEdited = true;
    if (selected && ['failed', 'interrupted'].includes(selected.status) && !selected.retryRequest && selected.requestText
      && (!selected.editScope?.mode || selected.editScope.mode === 'unrestricted')) {
      selected.retryRequest = { conversationId, novelId: history.novelId || null, persistence: 'chat', userMessageId: selected.userMessageId,
        text: selected.requestText, taskId: selected.taskId, editorContext: { novelId: history.novelId || null }, editScope: { mode: 'unrestricted' },
        skillName: selected.selectedSkillName || undefined, executionMode:selected.executionMode, taskConstraints: selected.explicitTaskConstraints || {}, explicitTaskConstraints: selected.explicitTaskConstraints || {}, originHistory: !!selected.historyPrepared };
    }
    return { conversationId, novelId: history.novelId, historyRevision: Number(history.revision || 0), run: selected };
  },
  async _finalizeRun(run, event) {
    if (run.finalizing) return run.finalizing;
    const finish = async () => {
      const record = this._captureRun(run.runId);
      const terminal = event.type === 'turn_completed' ? 'completed' : event.type === 'turn_interrupted' ? 'interrupted' : 'failed';
      this.roleplayHost.cancel(run.runId);
      await require('./writingPreparationStage').settleStage(run,terminal);
      const taskResult = await this._evaluateTaskResult(run, terminal === 'completed');
      if(terminal==='completed')require('./writingPreparationStage').presentReceipt(run,taskResult);
      taskResult.execution.status = terminal;
      if (record) {
        record.status = 'finalizing'; record.confirmation = null; record.error = event.error || null;
        record.taskResult = taskResult; record.version++;
      }
      await this._updateProgress(run, { phase: terminal === 'completed' ? ({ completed: 'completed', 'awaiting-review': 'awaiting-review', unverified: 'goal-unverified', incomplete: 'goal-incomplete' })[taskResult.goalStatus] : terminal,
        goalStatus: terminal === 'completed' ? taskResult.goalStatus : terminal });
      if(run.userRejection&&run.persistence==='chat')await chatHistory.updateCodexBinding(run.conversationId,null);
      await this.ledger.finish(run.runId, terminal === 'completed' ? 'model_turn_completed' : terminal, {
        threadId: run.threadId, turnId: run.turnId, taskResult, failure: event.failure || null, usage: event.usage || null,
      });
      if (record) {
        this._captureRun(run.runId);
        record.status = terminal; record.version++; record.confirmation = null;
        delete record.checkpointError;
        await this._persistRecord(record);
      }
      this._finishRun(run.runId);
      this._emitEvent({ ...event, taskResult });
    };
    const finishing = finish().catch(error => {
      const record = this._captureRun(run.runId);
      if (record) { record.status = 'finalizing'; record.checkpointError = error.message; }
      this._emitEvent({ type: 'checkpoint_failed', runId: run.runId, conversationId: run.conversationId, error: '结果保存失败，正在重试：' + error.message });
      clearTimeout(this.checkpointTimers.get(run.runId));
      const timer = setTimeout(() => { this.checkpointTimers.delete(run.runId); run.finalizing = null; this._finalizeRun(run, event); }, 2000);
      timer.unref?.();
      this.checkpointTimers.set(run.runId, timer);
    });
    Object.defineProperty(run, 'finalizing', { value: finishing, writable: true, configurable: true, enumerable: false });
    return run.finalizing;
  },
};
