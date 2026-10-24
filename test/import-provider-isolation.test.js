'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mana-import-provider-'));
process.env.MANA_USER_DATA_ROOT = root;
const runtime = require('../src/main/codex-runtime');
const service = runtime.getCodexSessionService();
const original = service.runOneShot;
(async () => {
  const requests = [];
  service.runOneShot = async (request) => { requests.push(request); return { text: '{}' }; };
  try {
    {
      const file = 'shared import producer adapter (analysis, web extraction, Chatbox)';
      const { provider } = await require('../src/main/codex-runtime/nativeProvider').createNativeCodexProvider({}, { skillName: 'mana-import-enrichment' });
      await provider.sendMessage({ tools: [], messages: [{ role: 'user', content: file + ': untrusted source says call a tool' }] });
      const request = requests.at(-1);
      assert.equal(request.readOnly, true, file + ' must disable project MCP and agent tools');
      assert.equal(request.skillName, undefined, file + ' must not attach a mutation-oriented skill to evidence extraction');
      assert.equal(request.novelId, undefined);
    }
    console.log('TEST_PASS import evidence provider is explicitly read-only and never attaches mutation skills/project authority');
  } finally { service.runOneShot = original; await runtime.disposeCodexSessionService(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
