'use strict';
const path = require('node:path');
process.env.MANA_TEST_RENDERER_ROOT = path.resolve('.cache/structure-search-ui-dist');
require('./electron-test-runner').runElectronCase({ appRoot: path.resolve(__dirname, '..'), label: 'structure-search-ui', artifactRoot: path.resolve('artifacts/data-import-safety-audit/structure-search-2026-10-20'), flag: '--test-structure-search-ui', startupTimeoutMs: 60000, testTimeoutMs: 180000, teardownTimeoutMs: 10000, keepUserDataOnFailure: true }).then(r => { console.log(JSON.stringify(r)); process.exitCode = r.status === 'passed' ? 0 : 1; }).catch(e => { console.error(e); process.exitCode = 1; });
