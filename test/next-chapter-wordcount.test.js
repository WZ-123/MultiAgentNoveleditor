'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-next-chapter-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  try {
    const { scriptedConstraints } = require('./fixtures/semantic-task-fixture');
    const { createNovel } = require('../src/main/store/novels');
    const data = require('../src/main/store/novelData');
    const resources = require('../src/main/mcp/novelResources');
    const { evaluateTaskResult } = require('../src/main/codex-runtime/taskCompletion');
    const entry = await createNovel({ title: '正文计数', dir: path.join(root, 'novel') });
    const foreign = await createNovel({ title: '其他小说', dir: path.join(root, 'foreign') });
    await data.writeWorld(entry.dir, { lore: '界'.repeat(100000) });
    const oldRef = 'chapter:chapter-001.md';
    const nextRef = 'chapter:chapter-002.md';
    const otherRef = 'chapter:chapter-003.md';
    await data.writeChapter(foreign.dir, otherRef.slice(8), '外'.repeat(100000));
    const save = async (ref, count, mode = 'create') => {
      await data.writeChapter(entry.dir, ref.slice(8), '# 章节标题\n' + '文'.repeat(count));
      const current = await resources.readResource(entry, ref);
      return { resourceRef: ref, mode, newHash: current.sourceHash };
    };
    // Script the request and commit modes. Read counts and hashes from the saved files.
    const parse = (text, context) => ({...scriptedConstraints(text, 'mana-fiction-writing', context),savePolicy:'project'});
    const evaluate = (constraints, saved = [], extra = {}) => evaluateTaskResult({ entry, taskConstraints: constraints, committedResources: saved, ...extra }, true);
    let checks = 0;
    const test = async (name, fn) => { await fn(); checks++; console.log('PASS next-chapter ' + name); };
    const old = await save(oldRef, 100000, 'replace');
    let next = await save(nextRef, 100);
    await test('structured new-chapter scope does not count 100000 old words toward a 3000-word next chapter', async () => {
      const result = await evaluate(parse('写下一章，3000字', { resourceRef: oldRef }), [next]);
      assert.equal(result.constraints.wordCountScope, 'new_writing');
      assert.equal(result.checks.wordCount.actual, 100);
      assert.equal(result.goalVerified, false);
      assert.deepEqual(result.evidence.targetResourceRefs, [nextRef]);
      assert.equal(result.persistence.status, 'saved');
      assert.equal(result.checks.wordCount.blocking, false);
    });
    await test('explicit range honors exact requested boundaries and never rolls back a save', async () => {
      for (const [count, status] of [[2850, 'below_target'], [2999, 'below_target'], [3000, 'met'], [4000, 'met'], [4001, 'over_target'], [4200, 'over_target']]) {
        next = await save(nextRef, count);
        const result = await evaluate(parse('写下一章，3000—4000字'), [next]);
        assert.equal(result.checks.wordCount.status, status);
        assert.equal(result.goalVerified, status === 'met');
        assert.equal(result.savedResources.length, 1);
        assert.equal(resources.bodyChineseCharacterCount((await resources.readResource(entry, nextRef)).content), count);
      }
    });
    await test('unrelated existing chapter edits do not satisfy new writing', async () => {
      next = await save(nextRef, 100);
      const result = await evaluate(parse('写下一章，3000字'), [old, next]);
      assert.equal(result.checks.wordCount.actual, 100);
      assert.equal(result.goalVerified, false);
      const noNew = await evaluate(parse('写下一章，3000字'), [old]);
      assert.equal(noNew.checks.wordCount.actual, 0);
      const world = await resources.readResource(entry, 'world:lore');
      assert.equal(world.content.length, 100000);
      const nonChapter = await evaluate(parse('写下一章，3000字'), [{ resourceRef: 'world:lore', mode: 'create', newHash: world.sourceHash }]);
      assert.equal(nonChapter.checks.wordCount.actual, 0);
      assert.equal(nonChapter.goalVerified, false);
      assert.ok(noNew.objective.unmet.includes('word_count_target_missing'));
    });
    await test('no writes, stale hashes, foreign or missing creates and deleted chapters cannot count', async () => {
      const external = await resources.readResource(foreign, otherRef);
      assert.equal(resources.bodyChineseCharacterCount(external.content), 100000);
      for (const saved of [
        [],
        [{ resourceRef: otherRef, mode: 'create', newHash: external.sourceHash }],
        [{ ...next, newHash: 'stale' }],
        [{ resourceRef: otherRef, mode: 'create', newHash: 'missing' }],
        [{ ...next, mode: 'delete' }],
      ]) {
        const result = await evaluate(parse('写下一章，3000字'), saved);
        assert.equal(result.goalVerified, false);
        assert.equal(result.checks.wordCount.actual, 0);
      }
    });
    await test('current chapter and explicit whole-novel targets remain distinct', async () => {
      next = await save(nextRef, 3000, 'replace');
      const current = await evaluate(parse('将本章补足到3000字', { resourceRef: nextRef }), [next, old]);
      assert.equal(current.constraints.wordCountScope, 'target_resources');
      assert.equal(current.checks.wordCount.actual, 3000);
      assert.equal(current.goalVerified, true);
      const whole = await evaluate(parse('全书达到103000字'), [next]);
      assert.equal(whole.constraints.wordCountScope, 'whole_novel');
      assert.equal(whole.checks.wordCount.actual, 103000);
      assert.equal(whole.goalVerified, true);
      const missing = await evaluate(parse('本章3000字'), [next]);
      assert.equal(missing.goalVerified, false);
      assert.ok(missing.objective.unmet.includes('word_count_target_missing'));
    });
    await test('generic writing and legacy constraints count saved chapters, never every chapter', async () => {
      next = await save(nextRef, 100);
      for (const constraints of [parse('写3000字'), { operation: 'write', minBodyCjk: 3000 }]) {
        const result = await evaluate(constraints, [next]);
        assert.equal(result.checks.wordCount.actual, 100);
        assert.equal(result.goalVerified, false);
      }
    });
    await test('an empty first attempt can bind the chapter saved by a continuation', async () => {
      const first = await evaluate(parse('写下一章，3000字'));
      assert.deepEqual(first.constraints.wordCountResourceRefs, []);
      next = await save(nextRef, 3000);
      const continued = await evaluate(JSON.parse(JSON.stringify(first.constraints)), [next]);
      assert.equal(continued.goalVerified, true);
      assert.deepEqual(continued.constraints.wordCountResourceRefs, [nextRef]);
    });
    await test('create followed by replacement retains new-chapter identity', async () => {
      const created = next;
      next = await save(nextRef, 3000, 'replace');
      const result = await evaluate(parse('写下一章，3000字'), [created, next]);
      assert.equal(result.goalVerified, true);
      assert.equal(result.checks.wordCount.actual, 3000);
    });
    await test('persisted continuation binds original chapter and excludes unrelated later saves', async () => {
      next = await save(nextRef, 100);
      const first = await evaluate(parse('写下一章，3000字'), [next]);
      const runs = require('../src/main/store/chatRuns');
      const history = require('../src/main/store/chatHistory');
      const { prepareTaskContinuation } = require('../src/main/codex-runtime/taskContinuation');
      const thread = await history.createThread({ novelId: entry.id, title: '继续补足字数' });
      const continueTask = async (runId, saved, taskResult) => {
        const userMessageId = `${runId}-user`;
        await history.appendMessage(thread.id, { id: userMessageId, role: 'user', text: '继续补足字数' });
        await runs.save({ runId, conversationId: thread.id, novelId: entry.id, taskId: 'task', userMessageId,
          status: 'completed', savedResources: [saved], taskResult });
        await history.saveRunMessage(thread.id, { id: `${runId}-answer`, parentId: userMessageId, role: 'assistant', runtimeTaskRunId: runId });
        return prepareTaskContinuation({ conversationId: thread.id, novelId: entry.id, continueFromRunId: runId, text: '继续补足字数' });
      };
      let payload = await continueTask('first', next, first);
      assert.deepEqual(payload.taskConstraints.wordCountResourceRefs, [nextRef]);
      const other = await save(otherRef, 10000);
      let result = await evaluate(payload.taskConstraints, [other], { reusedSavedResources: payload.continuation.savedResources });
      assert.equal(result.checks.wordCount.actual, 100);
      assert.equal(result.goalVerified, false);
      const expanded = await save(nextRef, 3000, 'replace');
      result = await evaluate(payload.taskConstraints, [expanded], { reusedSavedResources: payload.continuation.savedResources });
      assert.equal(result.goalVerified, true);
      assert.equal(result.checks.wordCount.actual, 3000);
      payload = await continueTask('second', expanded, { ...result, goalVerified: false, goalStatus: 'incomplete' });
      result = await evaluate(payload.taskConstraints, [], { reusedSavedResources: payload.continuation.savedResources });
      assert.equal(result.goalVerified, true);
      await save(nextRef, 2900, 'replace');
      result = await evaluate(payload.taskConstraints, [], { reusedSavedResources: payload.continuation.savedResources });
      assert.equal(result.goalVerified, false);
      assert.equal(result.checks.wordCount.actual, 0);
    });
    console.log(`next-chapter-wordcount: ok (${checks} scenarios)`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
