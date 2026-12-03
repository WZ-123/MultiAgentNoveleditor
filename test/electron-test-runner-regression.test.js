'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseMarkers, runManagedCase } = require('../scripts/electron-test-runner');

const ROOT = path.resolve(__dirname, '..');
const fixture = path.join(ROOT, 'test/fixtures/electron-runner-child.js');

async function run(mode, overrides = {}) {
  const artifactRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-runner-artifacts-'));
  return runManagedCase({
    executable: process.execPath,
    args: [fixture, mode],
    cwd: ROOT,
    label: `runner-${mode}`,
    artifactRoot,
    startupTimeoutMs: 500,
    testTimeoutMs: 500,
    teardownTimeoutMs: 500,
    keepUserDataOnFailure: true,
    ...overrides,
  });
}

let failureCount = 0;
async function check(name, verify) {
  try {
    await verify();
    console.log(`TEST_PASS electron_runner_${name}`);
  } catch (error) {
    failureCount += 1;
    console.error(`TEST_FAIL electron_runner_${name}: ${error.message}`);
  }
}

(async () => {
  await check('existing_pass', async () => {
    const passed = await run('pass');
    assert.equal(passed.status, 'passed');
    assert.equal(passed.markers.passed.length, 1);
    assert.match(fs.readFileSync(passed.logPath, 'utf8'), /fixture stderr captured/u);
    assert.equal(fs.existsSync(passed.userDataRoot), false, 'successful case removes its isolated temporary root');
  });

  await check('existing_failures', async () => {
    const failed = await run('fail-marker');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.errorCode, 'assertion_failed');
    assert.equal(fs.existsSync(failed.userDataRoot), true, 'failed case retains its isolated user data');

    const noTerminal = await run('no-terminal');
    assert.equal(noTerminal.status, 'failed');
    assert.equal(noTerminal.errorCode, 'terminal_marker_missing');
  });

  await check('existing_timeout', async () => {
    const timedOut = await run('hang', { startupTimeoutMs: 150 });
    assert.equal(timedOut.status, 'timed_out');
    assert.equal(timedOut.errorCode, 'startup_timeout');
  });

  await check('interleaved_stderr_failure_is_not_lost', async () => {
    const result = await run('interleaved-failure');
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'assertion_failed');
    assert.deepEqual(result.markers.failed, ['interleaved-failure: synthetic assertion']);
    assert.deepEqual(result.markers.passed, ['after-interleave']);
    assert.equal(result.markers.done, true);
    assert.equal(fs.readFileSync(result.logPath, 'utf8'), 'progress-without-newlineTEST_FAIL interleaved-failure: synthetic assertion\n\nTEST_PASS after-interleave\nTEST_DONE\n');
  });

  await check('truncated_done_with_nonwhitespace_tail_is_not_terminal', async () => {
    const result = await run('truncated-done');
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'terminal_marker_missing');
    assert.equal(result.markers.done, false);
    assert.equal(parseMarkers(`TEST_DONE${' '.repeat(64 * 1024)}:tail\n`).done, false);
    assert.equal(fs.readFileSync(result.logPath, 'utf8').includes(':tail\n'), true);
  });

  await check('marker_contract', async () => {
    const markers = parseMarkers('TEST_PASS one\r\nnoise\nTEST_FAIL two\nTEST_SUMMARY 1/2\nTEST_SCREENSHOT shot.png\nTEST_DONE\n');
    assert.deepEqual(markers, {
      passed: ['one'],
      failed: ['two'],
      summaries: ['1/2'],
      done: true,
      screenshots: ['shot.png'],
    });
  });

  await check('split_multibyte_and_dual_stream_markers', async () => {
    const result = await run('split-utf8');
    assert.equal(result.status, 'passed');
    assert.equal(result.markers.passed[0] === 'split-utf8', true);
    const log = fs.readFileSync(result.logPath, 'utf8');
    assert.equal(log.includes('前缀🙂测试后缀\n'), true, 'split UTF-8 must be decoded per stream, not per chunk');
    assert.equal(result.markers.done, true);
  });

  await check('long_non_marker_line', async () => {
    const result = await run('long-line');
    assert.equal(result.status, 'passed');
    assert.equal(result.markers.passed[0] === 'long-line', true);
    const log = fs.readFileSync(result.logPath, 'utf8');
    assert.equal(log.includes(`${'x'.repeat(256 * 1024)}\nTEST_PASS long-line`), true, 'the log retains the complete long line');
  });

  await check('bounded_marker_count', async () => {
    const result = await run('marker-flood');
    assert.equal(result.status, 'passed');
    assert.equal(result.markers.passed.length, 256, 'receipt markers must have a fixed capacity');
    assert.equal(result.markers.passed[0] === 'item-0', true);
    assert.equal(result.markers.passed.at(-1) === 'item-255', true);
    assert.equal(result.markers.done, true);
  });

  await check('bounded_marker_line_with_complete_log', async () => {
    const result = await run('long-marker');
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'assertion_failed');
    assert.equal(result.markers.failed[0].length <= 64 * 1024, true, 'marker details must be bounded');
    const log = fs.readFileSync(result.logPath, 'utf8');
    assert.equal(log.includes(':tail\nTEST_DONE'), true, 'bounding marker details must not truncate the log');
  });

  await check('log_backpressure', async () => {
    const originalCreateWriteStream = fs.createWriteStream;
    let maximumBuffered = 0;
    fs.createWriteStream = (filename, options) => {
      const stream = originalCreateWriteStream(filename, { ...options, highWaterMark: 16 });
      const originalWrite = stream._write;
      const write = stream.write;
      stream._write = function slowWrite(chunk, encoding, callback) {
        setTimeout(() => originalWrite.call(this, chunk, encoding, callback), 2);
      };
      stream.write = function measuredWrite(...args) {
        const result = write.apply(this, args);
        maximumBuffered = Math.max(maximumBuffered, this.writableLength);
        return result;
      };
      return stream;
    };
    try {
      const result = await run('backpressure');
      assert.equal(result.status, 'passed');
      assert.equal(maximumBuffered <= 512 * 1024, true, `log buffered ${maximumBuffered} bytes beyond the two in-flight stream chunks`);
      const log = fs.readFileSync(result.logPath, 'utf8');
      for (let index = 0; index < 24; index += 1) {
        const stream = index % 2 === 0 ? 'stdout' : 'stderr';
        assert.equal(log.includes(`${stream}-${index}:`), true, `missing ${stream} chunk ${index}`);
      }
      assert.equal(log.includes('TEST_PASS backpressure\nTEST_DONE'), true);
    } finally {
      fs.createWriteStream = originalCreateWriteStream;
    }
  });

  assert.equal(failureCount === 0, true, `${failureCount} electron runner regression groups failed`);
})().catch((error) => {
  console.error('TEST_FAIL electron-test-runner-regression', error?.stack || error);
  process.exitCode = 1;
});
