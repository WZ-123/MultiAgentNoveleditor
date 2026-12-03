'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runManagedCase } = require('../scripts/electron-test-runner');

const fixture = path.join(__dirname, 'fixtures/electron-runner-child.js');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-e2e-local-secret-'));
  const protectedRoot = path.join(root, 'protected-user-data');
  const caseRoot = path.join(root, 'managed-case');
  const artifactRoot = path.join(root, 'artifacts');
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  fs.mkdirSync(protectedRoot, { recursive: true });
  fs.writeFileSync(path.join(protectedRoot, 'sentinel.txt'), 'do-not-change', { mode: 0o600 });
  process.env.MANA_USER_DATA_ROOT = protectedRoot;
  try {
    const receipt = await runManagedCase({
      label: 'local-secret-isolation',
      executable: process.execPath,
      args: [fixture, 'local-secret'],
      tempRoot: caseRoot,
      artifactRoot,
      env: {
        MANA_TEST_PROTECTED_USER_DATA_ROOT: protectedRoot,
        MANA_TEST_EXPECTED_USER_DATA_ROOT: path.join(caseRoot, 'user-data'),
      },
    });
    assert.equal(receipt.status, 'passed', receipt.message);
    assert.deepEqual(receipt.markers.passed, ['local-secret-isolation']);
    assert.equal(receipt.markers.done, true);
    assert.equal(receipt.userDataRoot, path.join(caseRoot, 'user-data'));
    assert.equal(fs.existsSync(caseRoot), false, 'successful managed cases remove their isolated temporary root');
    assert.deepEqual(fs.readdirSync(protectedRoot), ['sentinel.txt'], 'the pre-existing user directory gains no credential files');
    assert.equal(fs.readFileSync(path.join(protectedRoot, 'sentinel.txt'), 'utf8'), 'do-not-change');
    console.log('TEST_PASS electron-e2e-local-secret-regression');
  } finally {
    if (previousRoot == null) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => { console.error(`TEST_FAIL electron-e2e-local-secret-regression: ${error.stack || error}`); process.exitCode = 1; });

module.exports = { run };
