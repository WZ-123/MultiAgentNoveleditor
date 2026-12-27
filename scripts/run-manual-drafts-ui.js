'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
process.env.MANA_TEST_RENDERER_ROOT = path.resolve('.cache/manual-drafts-ui-dist');
const artifactRoot = path.resolve(process.env.MANA_MANUAL_DRAFTS_ARTIFACT_ROOT || 'artifacts/data-import-safety-audit/manual-drafts-2026-10-20');
process.env.MANA_MANUAL_DRAFTS_ARTIFACT_ROOT = artifactRoot;
const sources = ['src/App.jsx','src/components/NovelDataBrowser.jsx','src/components/DataTabContent.jsx','src/components/CharacterEditDialog.jsx','src/components/characterFormDraft.mjs','src/components/dataTabSave.mjs','src/components/manualDraftIdentity.mjs','src/main/store/manualDrafts.js','src/main/store/novelData.js','src/main/store/projectTransactions.js','src/main/import/analyzer.js','src/main/import/analysisJobs.js','src/main/ipc/novel.js','src/main/lan/remoteServer.js','src/main/mcp/mutationService.js','preload.js','main.js','test/manual-drafts-ui-e2e.js'];
const snapshot = () => Object.fromEntries(sources.map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const before = snapshot();
require('./electron-test-runner').runElectronCase({ appRoot: path.resolve(__dirname, '..'), label: 'manual-drafts-ui', artifactRoot, flag: '--test-manual-drafts-ui', startupTimeoutMs: 60000, testTimeoutMs: 180000, keepUserDataOnFailure: true }).then(result => {
  const after = snapshot(), changed = sources.filter(file=>before[file]!==after[file]);
  const receipt = {...result, sourceBefore:before, sourceAfter:after, changedDuringRun:changed};
  fs.writeFileSync(path.join(artifactRoot, 'ui-run-receipt.json'),JSON.stringify(receipt,null,2));
  console.log(JSON.stringify({...result,changedDuringRun:changed}));
  process.exitCode = result.status === 'passed' && !changed.length ? 0 : 1;
}).catch(error => { console.error(error); process.exitCode = 1; });
