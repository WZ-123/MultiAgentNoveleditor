'use strict';
// Independent acceptance. Run from the target Git worktree with its pinned Node.
// With --paired the real paired loopback server operates on a synthetic project.
// It scans into temporary staging only. No model, GUI or external requests.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const project = Module.createRequire(path.join(process.cwd(), 'package.json'));
const report = [];
const differences = [];

function check(name, work) {
  return Promise.resolve().then(work).then(() => { report.push(name); }, error => { differences.push(name + ' — ' + error.message); });
}
function normalized(value) { return JSON.parse(JSON.stringify(value)); }

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-pair-fixture-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'store');
  try {
    const remote = project('./src/main/lan/remoteServer');
    let envelope = { ok: true, value: { sample: 'public' } };
    let desktopCall, browserCall, desktop;
    const desktopContext = { require(id) {
      if (id !== 'electron') throw new Error('unexpected sandbox import ' + id);
      return {
        contextBridge: { exposeInMainWorld(name, value) { assert.equal(name, 'mana'); desktop = value; } },
        ipcRenderer: { invoke: async (channel, payload) => { desktopCall = { channel, payload }; return envelope; } },
      };
    } };
    vm.runInNewContext(await fs.readFile('preload.js', 'utf8'), desktopContext);
    const browserContext = { window: {}, fetch: async (url, init) => {
      assert.equal(url, '/api/rpc'); browserCall = JSON.parse(init.body);
      return { status: 200, ok: true, headers: new Headers(), json: async () => envelope };
    } };
    vm.runInNewContext(remote._debug.bridgeScript(), browserContext);
    const browser = browserContext.window.mana;
    await check('published methods match desktop, apart from the two desktop LAN settings', () => {
      const absent = [];
      const extra = [];
      for (const [group, methods] of Object.entries(desktop)) {
        if (typeof methods !== 'object') continue;
        for (const id of Object.keys(methods)) if (!(id in browser[group])) absent.push(group + '.' + id);
        for (const id of Object.keys(browser[group])) if (!(id in methods)) extra.push(group + '.' + id);
      }
      assert.deepEqual(absent.sort(), ['lanRemote.rotateCode', 'lanRemote.setEnabled']);
      assert.deepEqual(extra, []);
    });
    const groups = Object.keys(desktop).filter(k => typeof desktop[k] === 'object' && !['fs', 'lanRemote', 'prompt'].includes(k));
    for (const args of [Array.from({length: 8}, (_, i) => ({i, retry: true, forceDomains: ['world'], reviewFeedback: 'fixture'})), []]) {
      await check('shared ordinary request parameters: ' + args.length + ' arguments', async () => {
        let count = 0;
        for (const group of groups) for (const method of Object.keys(desktop[group])) {
          if (method.startsWith('on') || typeof browser[group][method] !== 'function') continue;
          desktopCall = browserCall = null;
          await desktop[group][method](...args);
          try { await browser[group][method](...args); }
          catch (error) { if (error.message.includes('本机窗口')) { assert.equal(browserCall, null); continue; } throw error; }
          assert.deepEqual(normalized(desktopCall), browserCall, group + '.' + method);
          count++;
        }
        assert.ok(count >= 158); console.log('ordinary payloads:', count);
      });
    }
    for (const [args, expected] of [
      [['project-X'], { novelId: 'project-X', options: {} }],
      [['project-X', { chapterNames: ['chapter-002.md'] }], {novelId: 'project-X', options: {chapterNames: ['chapter-002.md']}}],
    ]) {
      await check('existing-project scan ' + JSON.stringify(expected.options), async () => {
        await remote._debug.assertRpcAllowed('mana:import:scanExisting', expected);
        assert.equal(typeof browser.import.scanExisting, 'function');
        await browser.import.scanExisting(...args);
        assert.deepEqual(browserCall, {channel: 'mana:import:scanExisting', payload: expected});
      });
    }
    await check('conflict selection keeps run and session identities distinct on the existing host channel', async () => {
      const opts = {resolvedContent: 'fixture', userNote: 'choice', matchCharacterId: 'character-A'};
      for (const [method,key] of [['resolveRunConflict','runId'], ['resolveConflict','sessionId']]) {
        assert.equal(typeof browser.import[method], 'function'); await browser.import[method]('scope', 'item', 'left', opts);
        assert.deepEqual(browserCall, { channel:'mana:import:resolveConflict',payload:{[key]:'scope',itemId:'item',decision:'left',...opts} });
      }
    });
    for (const codeField of ['code', 'errorCode']) {
      await check('host semantic error ' + codeField + ' and details survive both bridges', async () => {
        envelope = {ok:false,error:'fixture busy',[codeField]:'codex_turn_active',details:{phase:'switch'}};
        for (const api of [desktop,browser]) {
          await assert.rejects(api.modelConfig.setActive('test-connection','test-model','high',1), e => {
            assert.equal(e.message,'fixture busy'); assert.equal(e.code,'codex_turn_active'); assert.deepEqual(normalized(e.details), {phase:'switch'}); return true;
          });
        }
      });
    }
    if (!process.argv.includes('--paired')) return;
    const ipcMain = { handle() {} };
    const previousLoad = Module._load;
    let started = false;
    try {
      Module._load = function (id, ...args) {
        if (id === 'electron') return {ipcMain, webContents:{getAllWebContents:()=>[]}};
        return previousLoad.call(this,id,...args);
      };
      project('./src/main/lan/ipcBridge').install();
      project('./src/main/ipc/import').registerImportIpc();
      project('./src/main/ipc/modelConfig').registerModelConfigIpc();
      const novels = project('./src/main/store/novels');
      const data = project('./src/main/store/novelData');
      const projectRecord = await novels.createNovel({dir:path.join(root,'synthetic-project'),title:'远程扫描验收'});
      await novels.openNovel(projectRecord.id);
      const names = ['chapter-001.md', 'chapter-002.md'];
      const texts = ['# One\nSynthetic first chapter.', '# Two\nSynthetic second chapter.'];
      for (let i=0;i<names.length;i++) await data.writeChapter(projectRecord.dir, names[i], texts[i]);
      const status = await remote.start({host:'127.0.0.1',port:0}); started=true;
      const origin = 'http://127.0.0.1:' + status.port;
      const auth = await fetch(origin + '/api/lan/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:status.accessCode}),redirect:'manual'});
      assert.equal(auth.status,302);
      const cookie = auth.headers.get('set-cookie').split(';')[0];
      const request = (resource, init={}) => {
        const dest = new URL(resource, origin); assert.equal(dest.origin, origin);
        return fetch(dest,{...init,headers:{...init.headers,Cookie:cookie},redirect:'error'});
      };
      const liveCtx = {window:{},fetch:request,TextDecoder,console};
      vm.runInNewContext(await (await request('/__mana_remote_bridge.js')).text(),liveCtx);
      const api = liveCtx.window.mana;
      const service = project('./src/main/codex-runtime').getCodexSessionService();
      // The host gets the real busy-error path without starting a model turn.
      service.activeRuns.set('synthetic-running-turn',{runId:'synthetic-running-turn'});
      try {
        await check('paired model switch receives the real host busy code without interrupting', async () => {
          await assert.rejects(api.modelConfig.setActive('synthetic','fixture','high',1), e => {
            assert.equal(e.code,'codex_turn_active'); assert.ok(e.message); return true;
          }); assert.equal(service.activeRuns.size,1);
        });
      } finally { service.activeRuns.delete('synthetic-running-turn'); }
      for (const [options, expected] of [[undefined,texts],[{chapterNames:[names[1]]},[texts[1]]]]) {
        await check('paired scan: ' + (options ? 'selected chapter' : 'whole book'), async () => {
          assert.equal(typeof api.import.scanExisting,'function');
          const run = options ? await api.import.scanExisting(projectRecord.id,options) : await api.import.scanExisting(projectRecord.id);
          assert.equal(run.state,'staged'); assert.equal(run.targetNovelId,projectRecord.id);
          const reloaded = await api.import.get(run.runId);
          assert.equal(reloaded.importId,run.importId);
          const dir = path.join(process.env.MANA_USER_DATA_ROOT,'import-staging',run.importId,'chapters');
          const staged = (await fs.readdir(dir)).filter(s=>s.endsWith('.md')).sort();
          assert.deepEqual(await Promise.all(staged.map(file=>fs.readFile(path.join(dir,file),'utf8'))),expected);
          assert.deepEqual(await Promise.all(names.map(file=>fs.readFile(path.join(projectRecord.dir,'chapters',file),'utf8'))),texts);
          const cancelled = await api.import.cancel(run.runId); assert.equal(cancelled.state,'cancelled');
        });
      }
    } finally {
      if (started) await remote.stop();
      Module._load = previousLoad;
    }
  } finally { await fs.rm(root,{recursive:true,force:true}); }
}
main().then(()=>{
  for(const name of report) console.log('PASS',name);
  for(const reason of differences) console.log('FAIL',reason);
  console.log('totals',report.length,'passed',differences.length,'failed');
  process.exitCode=Number(differences.length>0);
}).catch(e=>{ console.error(e.stack||e);process.exitCode=2; });
