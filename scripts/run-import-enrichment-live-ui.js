'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { runElectronCase } = require('./electron-test-runner');
const resumeRoot = process.env.MANA_IMPORT_RESUME_USER_DATA;
if (resumeRoot && !resumeRoot.includes('mana-import-enrichment-live-ui-')) throw new Error('resume only isolated acceptance user data');
async function run() {
  // Long native runs must keep the same lazy-loaded assets even if another
  // workspace build replaces dist while the model is reading the novel.
  const ownedRenderer = !process.env.MANA_TEST_RENDERER_ROOT;
  if (ownedRenderer) {
    process.env.MANA_TEST_RENDERER_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-import-renderer-'));
    await fs.cp(path.resolve(__dirname, '../dist'), process.env.MANA_TEST_RENDERER_ROOT, {recursive:true});
  }
  try {
    return await runElectronCase({ userDataRoot: resumeRoot, appRoot: path.resolve(__dirname, '..'), label: 'import-enrichment-live-ui', artifactRoot: path.resolve(process.env.MANA_IMPORT_LIVE_LOG_DIR || 'artifacts/data-import-safety-audit/closure-2026-10-20/test-runs'), flag: '--test-import-enrichment-live', startupTimeoutMs: 60000, testTimeoutMs: process.env.MANA_EXISTING_SCAN_DIR ? 14400000 : process.env.MANA_IMPORT_BATCH_DIR ? 5400000 : process.env.MANA_NOVEL_IMPORT === '1' ? 5400000 : process.env.MANA_CHARACTER_ACCEPTANCE === '1' ? 1800000 : 720000, teardownTimeoutMs: 10000, keepUserDataOnFailure: true });
  } finally {
    if (ownedRenderer) await fs.rm(process.env.MANA_TEST_RENDERER_ROOT, {recursive:true,force:true});
  }
}
run().then((receipt) => { console.log((receipt.status === 'passed' ? 'TEST_PASS ' : 'TEST_FAIL ') + 'LIVE_UI_RUNNER ' + JSON.stringify(receipt)); process.exitCode = receipt.status === 'passed' ? 0 : 1; }).catch((e) => { console.error(e); process.exitCode = 1; });
