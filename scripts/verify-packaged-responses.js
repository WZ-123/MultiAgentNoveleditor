'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createFakeResponsesServer } = require('../test/fixtures/fake-responses-server');

// Executed by the packaged Electron binary in Node mode. Only the provider is
// local. The host, app-server binary and MCP child come from the package.
async function verifyPackagedResponses(resourcesRoot) {
  assert.equal(path.resolve(resourcesRoot), path.resolve(process.resourcesPath));
  const host = path.resolve(resourcesRoot, 'app.asar', 'src/main/codex-runtime/codexSessionService.js');
  const { CodexSessionService } = require(host);
  const service = new CodexSessionService();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let cancelPending = false;
  let toolReturned = false;
  const provider = await createFakeResponsesServer({
    async respond(body) {
      if (cancelPending) {
        entered.resolve();
        await release.promise;
        return { text: 'LATE_FIXTURE_RESPONSE' };
      }
      const result = body.input?.find(item => item.type === 'function_call_output' && JSON.stringify(item.output).includes('responses+mcp'));
      if (result) {
        toolReturned = true;
        return { text: 'true' };
      }
      return { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} };
    },
  });
  const route = () => ({
    connection: {
      id: 'release-fixture', name: 'Release fixture', kind: 'api', templateId: 'custom',
      baseUrl: provider.origin, auth: { mode: 'bearer' }, discovery: { status: 'ok' },
    },
    model: { id: 'release-fixture', capabilities: {}, verification: {} },
    apiKey: 'inert-loopback-fixture', credentialRevision: 1, fingerprint: 'release-fixture',
  });
  const timeout = AbortSignal.timeout(55000);
  const controller = new AbortController();
  try {
    const verified = await service.verifyModel({ mode: 'tools', candidateRoute: route(), signal: timeout });
    assert.equal(verified.ok, true);
    assert.equal(toolReturned, true, 'packaged MCP result must be returned to the provider');

    cancelPending = true;
    const started = Promise.withResolvers();
    const interrupted = Promise.withResolvers();
    const waitForAbort = new Promise((_, reject) => timeout.addEventListener('abort', () => reject(timeout.reason), { once: true }));
    const manager = service.processManager;
    let targetThread;
    let targetTurn;
    const observe = ({ method, params }) => {
      if (method === 'turn/started') {
        started.resolve({ threadId: params.threadId, turnId: params.turn?.id });
      }
      if (method === 'turn/completed' && params.threadId === targetThread && params.turn?.id === targetTurn &&
          ['interrupted', 'cancelled'].includes(params.turn.status)) interrupted.resolve();
    };
    manager.on('notification', observe);
    try {
      const pending = service.verifyModel({ mode: 'responses', candidateRoute: route(), signal: AbortSignal.any([controller.signal, timeout]) });
      const rejected = assert.rejects(pending, { code: 'setup_cancelled' });
      await Promise.race([entered.promise, rejected.then(() => { throw new Error('verification cancelled before provider entry'); }), waitForAbort]);
      const nativeTurn = await Promise.race([started.promise, waitForAbort]);
      const runs = [...service.activeRuns.values()];
      assert.equal(runs.length, 1, 'the held probe must be the only active run');
      targetThread = runs[0].threadId;
      targetTurn = runs[0].turnId;
      assert.ok(targetThread && targetTurn);
      assert.deepEqual(nativeTurn, { threadId: targetThread, turnId: targetTurn });
      controller.abort();
      await Promise.all([rejected, Promise.race([interrupted.promise, waitForAbort])]);
    } finally {
      manager.off('notification', observe);
    }
    return { fakeProviderMcpTurn: true, cancellation: true };
  } finally {
    controller.abort();
    release.resolve();
    await service.dispose();
    await provider.close();
  }
}

if (require.main === module) {
  verifyPackagedResponses(process.argv[2]).then(
    evidence => fs.writeFile(process.argv[3], JSON.stringify(evidence)),
  ).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
