'use strict';
// Deliberately requires explicit authorization before touching credentials.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
async function main() {
  if (!process.argv.includes('--authorized-temporary-auth')) throw new Error('Requires user approval for temporary auth copy and real model calls');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-ending-live-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const out = process.env.MANA_SOURCE_LIVE_OUT ? path.resolve(process.env.MANA_SOURCE_LIVE_OUT, 'ending-function-live.json') : path.resolve('artifacts/data-import-safety-audit/source-authority-2026-10-20/live.json');
  await fs.mkdir(path.dirname(out), { recursive: true });
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  const start = CodexProcessManager.prototype._start;
  CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY || path.resolve('.cache/codex-runtime/staging/codex'); return start.call(this); };
  const runtime = require('../src/main/codex-runtime');
  const service = runtime.getCodexSessionService();
  const receipt = { at: new Date().toISOString(), cases: [] };
  try {
    await fs.mkdir(path.join(root, 'codex-home'), { mode: 0o700 });
    await fs.copyFile(path.join(os.homedir(), '.codex/auth.json'), path.join(root, 'codex-home/auth.json'));
    await fs.chmod(path.join(root, 'codex-home/auth.json'), 0o600);
    assert.equal((await service.accountStatus()).account?.type, 'chatgpt');
    const route = service._subscriptionBootstrapRoute(); receipt.model = route.model.id;
    const data = require('../src/main/store/novelData');
    const jobs = require('../src/main/codex-runtime/narrativeReviewJobs');
    const entry = await require('../src/main/store/novels').createNovel({ title: '结局评阅隔离样本', dir: path.join(root, 'novel') });
    const ref = 'chapter:chapter-001.md';
    for (const [name, body, expected] of [
      ['closed-ending', '清晨，阿青终于在旧船底找到失落的钥匙。她把钥匙交还给等候多年的祖母，打开了被锁住的家门。祖母原谅了她当年的离去，两人相拥而泣。此后阿青留在家乡修船，再也没有失约。多年寻找钥匙、重回家门并取得祖母谅解的愿望，至此全部实现。', 'passed'],
      ['open-ending', '阿青想找回祖母失落的钥匙，打开家门并请求原谅。她走到旧船前，正要伸手探入船底，身后忽然传来脚步声。她回头，看见一个陌生人举起了刀。', 'failed'],
    ]) {
      const row = { name, expected }; receipt.cases.push(row);
      try {
        await data.writeChapter(entry.dir, 'chapter-001.md', body);
        const taskConstraints = { operation: 'write', targetResourceRefs: [ref], reviewTargetResourceRefs: [ref], reviewRequired: true, narrativeAuditRequired: true, requiresCompleteEnding: true, reviewScope: 'target_resources' };
        const run = { entry, taskConstraints, requestText: '创作完整短篇：主人公找到祖母遗失的钥匙、打开家门并获得祖母谅解，主要冲突应得到收束。', items: [], text: '评阅完成' };
        const bundle = await jobs.buildBundle(run, entry); bundle.priorFindings = [];
        const response = await service.runOneShot({ text: jobs.reviewInput(bundle), outputSchema: jobs.makeReviewSchema(bundle), readOnly: true, purpose: 'narrative_review', route });
        const report = jobs.resolveReview(JSON.parse(response.text), bundle); report.coveredResourceRefs = [ref];
        for (const [index, issue] of report.issues.entries()) { issue.issueId = 'content:review:' + index; issue.status = 'open'; }
        const resource = await require('../src/main/mcp/novelResources').readResource(entry, ref);
        run.items = bundle.sources.map(source => ({ type: 'reviewSourceDelivery', origin: 'host', status: 'completed', result: { structuredContent: { ...source, mode: 'content', offset: 0 } } }));
        run.committedResources = [{ resourceRef: ref, mode: 'replace', newHash: resource.sourceHash }];
        run.reviewSubmission = { origin: 'host_readonly_analysis', report };
        run.reviewRecord = await require('../src/main/codex-runtime/reviewLedger').assessReview(entry, { ...run, text: '```json\n' + JSON.stringify(report) + '\n```', resolutionAuthority: 'independent_review' });
        const result = await require('../src/main/codex-runtime/taskCompletion').evaluateTaskResult(run, true);
        Object.assign(row, { report, ending: result.contentReview.ending, goalStatus: result.goalStatus });
        assert.equal(report.ending.status, expected); assert.equal(result.goalVerified, expected === 'passed'); row.ok = true;
      } catch (error) { row.ok = false; row.error = { message: error.message, code: error.code }; }
      await fs.writeFile(out, JSON.stringify(receipt, null, 2)); console.log((row.ok ? 'PASS ' : 'FAIL ') + name);
    }
  } catch (error) { receipt.environmentError = { message: error.message, code: error.code }; }
  finally {
    try { await runtime.disposeCodexSessionService(); }
    finally {
      await fs.rm(root, { recursive: true, force: true });
      receipt.temporaryCredentialsRemoved = !(await fs.stat(root).catch(() => null));
      await fs.writeFile(out, JSON.stringify(receipt, null, 2));
    }
  }
  if (receipt.environmentError || receipt.cases.some(row => !row.ok)) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
