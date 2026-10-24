'use strict';
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const artifactRoot = path.join(repo, 'artifacts/data-import-safety-audit/enrichment-partial-failure');
require('./electron-test-runner').runManagedCase({ label: 'enrichment-partial-failure-ui', artifactRoot,
  executable: require('electron'), args: [path.join(repo, 'test/fixtures/enrichment-partial-failure-bootstrap.cjs'), '--no-sandbox', '--test-structure-search-ui', '--mute-audio'],
  cwd: repo, startupTimeoutMs: 60000, testTimeoutMs: 120000, keepUserDataOnFailure: true,
}).then(result => { console.log(JSON.stringify(result)); process.exitCode = result.status === 'passed' ? 0 : 1; }).catch(error => { console.error(error); process.exitCode = 1; });
