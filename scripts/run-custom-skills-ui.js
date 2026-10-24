'use strict';
const path = require('node:path');
process.env.MANA_TEST_RENDERER_ROOT = path.resolve('.cache/skills-repair-ui-dist');
require('./electron-test-runner').runElectronCase({ appRoot: path.resolve(__dirname, '..'), label: 'custom-skills-ui', artifactRoot: path.resolve('artifacts/chat-chain-audit/skills-repair-2026-10-20'), flag: '--test-custom-skills-ui', startupTimeoutMs: 60000, testTimeoutMs: 180000, teardownTimeoutMs: 10000, keepUserDataOnFailure: true }).then(result => { console.log(JSON.stringify(result)); process.exitCode = result.status === 'passed' ? 0 : 1; }).catch(error => { console.error(error); process.exitCode = 1; });
