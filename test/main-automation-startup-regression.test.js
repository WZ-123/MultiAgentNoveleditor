'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const fixture = path.join(__dirname, 'fixtures/main-automation-startup-child.cjs');
const cases = [
  { mode: 'direct-sync', flag: true, automated: true, failure: 'uncaught_exception', message: 'getPlatformAssetPattern is not defined' },
  { mode: 'managed-sync', managed: true, automated: true, failure: 'uncaught_exception', message: 'getPlatformAssetPattern is not defined' },
  { mode: 'direct-exception', flag: true, automated: true, failure: 'uncaught_exception', message: 'synthetic asynchronous startup failure' },
  { mode: 'managed-rejection', managed: true, automated: true, failure: 'unhandled_rejection', message: 'synchronous-free asynchronous rejection' },
  { mode: 'production-sync', automated: false },
  { mode: 'packaged-sync', flag: true, managed: true, automated: false },
];

let failed = 0;
for (const testCase of cases) {
  const args = [fixture, testCase.mode];
  if (testCase.flag) args.push('--test-startup-synthetic');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MANA_AUTOMATED_TEST;
  if (testCase.managed) env.MANA_AUTOMATED_TEST = '1';
  const result = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 5_000 });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  try {
    assert.equal(result.status === 0, false, `${testCase.mode} must fail`);
    assert.equal(output.includes('getPlatformAssetPattern is not defined') || !testCase.mode.endsWith('-sync'), true, `${testCase.mode} preserves the original failure`);
    assert.equal(output.includes('SYNTHETIC_ERROR_BOX'), false, `${testCase.mode} must not show a synthetic error box`);
    assert.equal(output.includes(`SYNTHETIC_BEFORE_BACKEND uncaught=${testCase.automated ? 1 : 0} rejection=${testCase.automated ? 1 : 0} automated=${testCase.automated || testCase.managed ? 1 : 0}`), true, `${testCase.mode} protection boundary`);
    assert.equal(output.includes(`TEST_FAIL main_${testCase.failure || ''}`), testCase.automated, `${testCase.mode} TEST_FAIL contract`);
    assert.equal(output.includes('SYNTHETIC_APP_EXIT 1'), testCase.automated, `${testCase.mode} app.exit contract`);
    if (testCase.automated) assert.equal(output.includes(testCase.message), true, `${testCase.mode} asynchronous error detail`);
    console.log(`TEST_PASS main_automation_${testCase.mode}`);
  } catch (error) {
    failed += 1;
    console.error(`TEST_FAIL main_automation_${testCase.mode}: ${error.message}`);
    console.error(output.slice(-4_000));
  }
}

assert.equal(failed === 0, true, `${failed} main automation startup cases failed`);
