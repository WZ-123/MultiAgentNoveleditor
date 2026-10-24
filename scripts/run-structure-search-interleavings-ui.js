'use strict';
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
process.env.MANA_TEST_RENDERER_ROOT = path.join(repo, '.cache/structure-search-interleavings-dist');
const artifactRoot = path.join(repo, 'artifacts/data-import-safety-audit/structure-search-2026-10-20/interleaving-fix');
process.env.MANA_INTERLEAVING_ARTIFACT_ROOT = artifactRoot;
require('./electron-test-runner').runManagedCase({ label: 'interleavings-structure-search', artifactRoot,
  executable: require('electron'), args: [path.join(repo, 'test/fixtures/structure-search-interleavings-bootstrap.cjs'), '--no-sandbox', '--test-structure-search-ui', '--mute-audio'],
  cwd: repo, startupTimeoutMs: 60000, testTimeoutMs: 180000, keepUserDataOnFailure: true,
}).then(result => { console.log(JSON.stringify(result)); process.exitCode = result.status === 'passed' ? 0 : 1; }).catch(error => { console.error(error); process.exitCode = 1; });
