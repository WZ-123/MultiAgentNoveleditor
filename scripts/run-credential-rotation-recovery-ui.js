'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createFakeResponsesServer, requestInputText } = require('../test/fixtures/fake-responses-server');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'artifacts/chat-chain-audit/credential-rotation-2026-10-20/recovery');
const findText = (v, prefix) => { if (typeof v === 'string' && v.startsWith(prefix)) return v; if (v && typeof v === 'object') for (const c of Object.values(v).reverse()) { const r = findText(c, prefix); if (r) return r; } return null; };
const findPatch = v => { if (typeof v === 'string') { try { return findPatch(JSON.parse(v)); } catch { const a = v.indexOf('{'), b = v.lastIndexOf('}'); if (a >= 0 && b > a) try { return findPatch(JSON.parse(v.slice(a, b + 1))); } catch {} return null; } } if (v && typeof v === 'object') { if (v.preparedOnly && v.patch) return v.patch; for (const c of Object.values(v).reverse()) { const r = findPatch(c); if (r) return r; } } return null; };
const binary = process.platform === 'darwin' ? path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron') : path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
async function main() {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-credential-novel-ui-'));
  await fs.mkdir(output, { recursive: true });
  let candidate;
  const fake = await createFakeResponsesServer({ models: [{ id: 'deepseek-v4-flash' }], respondTaskIntent(_body, intent) {
    // Deterministic semantic transport fixture, not evidence of model understanding.
    const value = JSON.parse(intent.text);
    Object.assign(value, { operation: 'edit', savePolicy: 'project', writingMode: 'ordinary', targetResourceRefs: ['chapter:chapter-001.md'], requiredReadResourceRefs: [], reviewTargetResourceRefs: [], reviewRequired: false, reviewScope: 'observed_resources' });
    return { text: JSON.stringify(value) };
  }, respond(body) {
    const input = body.input || [];
    const wire = requestInputText(input);
    if (wire.includes('Reply with exactly: MANA_RESPONSES_OK')) return { text: 'MANA_RESPONSES_OK' };
    if (wire.includes('Call the connection_probe tool exactly once')) return input.some(i => i.type === 'function_call_output') ? { text: 'true' } : { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} };
    const preparation = findText(input, '生成本次写作候选（writing_preparation）');
    if (preparation) {
      assert.match(preparation, /门前/);
      const context = preparation.split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).find(value => typeof value?.request === 'string');
      assert.ok(context, 'preparation must contain current request');
      const desktop = context.request.includes('门前有一盏灯。');
      assert.equal(fake.requests.at(-1).headers.authorization, 'Bearer FAKE-NOVEL-'+(desktop ? 'desktop' : 'lan'), 'chapter author must use the newly rotated credential');
      candidate = { participantCharacterRefs: [], narrativePerspective: null, changes: [{ resourceRef: 'chapter:chapter-001.md', replacements: [{ oldText: desktop ? '门前有一盏灯。' : '门前亮起一盏灯。', newText: desktop ? '门前亮起一盏灯。' : '门前亮着两盏灯。', all: false }] }] };
      return { text: JSON.stringify(candidate) };
    }
    if (findText(input, '针对候选的具体缺项执行一次定向修订')) return { text: JSON.stringify(candidate) };
    const review = findText(input, '对冻结正文及资料进行一次只读一致性审查');
    if (review) { const bundle = JSON.parse(review.slice(review.indexOf('\n') + 1)); return { text: JSON.stringify({ reviews: bundle.targets.map(resourceRef => ({ resourceRef, aspects: ['timeline', 'viewpoint', 'character', 'world', 'style', 'format'], conclusion: '隔离确定性接口夹具，不代表文学质量验收。', limitations: [] })), issues: [], resolutions: [] }) }; }
    const committing = findText(input.findLast(i => i.role === 'user'), '提交本任务已冻结的候选');
    if (committing) {
      const boundary = input.findLastIndex(i => i.role === 'user' && findText(i, '提交本任务已冻结的候选'));
      const current = input.slice(Math.max(0, boundary));
      if (current.some(i => i.type === 'custom_tool_call_output')) return { text: '轮换后的正式修改已提交。' };
      const patch = findPatch(current);
      if (patch) return { customToolName: 'apply_patch', input: patch };
      return { namespace: 'mcp__novel_tools', toolName: 'prepare_novel_patch', arguments: JSON.parse(committing.match(/参数 (\{[^}]+\})/u)[1]) };
    }
    return { text: '隔离运输夹具结束。' };
  } });
  async function phase(name) {
    return new Promise((resolve, reject) => {
      const child = spawn(binary, ['test/credential-rotation-novel-ui.cjs', '--mute-audio'], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, MANA_USER_DATA_ROOT: data, MANA_AUTOMATED_TEST: '1', MANA_CREDENTIAL_NOVEL_PHASE: name, MANA_CREDENTIAL_FIXTURE_ORIGIN: fake.origin }, stdio: ['ignore', 'pipe', 'pipe'] });
      let ready = false, logs = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('novel UI phase timed out: ' + name)); }, 180000);
      child.stdout.on('data', b => { const text = b.toString(); process.stdout.write(text); logs += text; if (name === 'exercise' && !ready && logs.includes('CREDENTIAL_NOVEL_CRASH_READY')) { ready = true; child.kill('SIGKILL'); } });
      child.stderr.on('data', b => { process.stderr.write(b); logs += b; });
      child.on('error', reject);
      child.on('exit', (code, signal) => { clearTimeout(timer); (name === 'exercise' ? ready && signal === 'SIGKILL' : code === 0 && logs.includes('CREDENTIAL_NOVEL_RECOVERED')) ? resolve({ name, code, signal }) : reject(Error(`UI ${name} failed: ${code}/${signal}`)); });
    });
  }
  try {
    const exercise = await phase('exercise');
    const owned = JSON.parse(await fs.readFile(path.join(data, 'runtime-owned-pid.json'), 'utf8'));
    if (process.platform !== 'win32' && Number.isSafeInteger(owned.pid) && owned.pid > 1) { try { process.kill(-owned.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    const requestsBeforeRestart = fake.requests.length;
    const recover = await phase('recover');
    assert.equal(fake.requests.length, requestsBeforeRestart, 'restart must not replay a completed write or old approval');
    const classify = authorization => authorization === 'Bearer FAKE-NOVEL-INITIAL' ? 'initial' : authorization === 'Bearer FAKE-NOVEL-desktop' ? 'desktop-rotated' : authorization === 'Bearer FAKE-NOVEL-lan' ? 'lan-rotated' : 'unexpected';
    const counts = {};
    for (const r of fake.requests) { const kind = classify(r.headers.authorization); assert.notEqual(kind, 'unexpected'); counts[kind] = (counts[kind] || 0) + 1; }
    await fs.writeFile(path.join(output, 'novel-process-results.json'), JSON.stringify({ exercise, recover, noAutomaticReplay: true, requestCountsByCredential: counts, realProvider: false }, null, 2));
    console.log('credential-rotation-recovery-ui: ok (desktop + LAN approved formal chapter writes, SIGKILL, fresh app readback, no replay)');
  } finally { await fake.close(); await fs.rm(data, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
