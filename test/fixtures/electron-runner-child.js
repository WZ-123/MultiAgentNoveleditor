'use strict';

const mode = process.argv[2] || 'pass';
if (mode === 'pass') {
  console.log('TEST_PASS fixture-pass');
  console.error('fixture stderr captured');
  console.log('TEST_DONE');
} else if (mode === 'fail-marker') {
  console.log('TEST_FAIL fixture-failure: synthetic assertion');
  console.log('TEST_DONE');
} else if (mode === 'no-terminal') {
  console.log('TEST_PASS fixture-no-terminal');
} else if (mode === 'hang') {
  setInterval(() => {}, 1_000);
}
if (mode === 'interleaved-failure') {
  process.stdout.write('progress-without-newline');
  setTimeout(() => {
    process.stderr.write('TEST_FAIL interleaved-failure: synthetic assertion\n');
    setTimeout(() => process.stdout.write('\nTEST_PASS after-interleave\nTEST_DONE\n'), 5);
  }, 5);
}
if (mode === 'truncated-done') {
  process.stdout.write('TEST_PASS truncated-done\n');
  process.stdout.write(`TEST_DONE${' '.repeat(64 * 1024)}:tail\n`);
}
if (mode === 'split-utf8') {
  const bytes = Buffer.from('前缀🙂测试后缀\n', 'utf8');
  const chunks = [bytes.subarray(0, 5), bytes.subarray(5, 9), bytes.subarray(9, 13), bytes.subarray(13)];
  const writeNext = (index) => {
    if (index < chunks.length) {
      process.stdout.write(chunks[index]);
      setTimeout(() => writeNext(index + 1), 5);
      return;
    }
    process.stderr.write('TEST_PASS split-');
    setTimeout(() => {
      process.stderr.write('utf8\nTEST_');
      setTimeout(() => process.stderr.write('DONE\n'), 5);
    }, 5);
  };
  writeNext(0);
}
if (mode === 'long-line') {
  process.stdout.write(`${'x'.repeat(256 * 1024)}\nTEST_PASS long-line\nTEST_DONE\n`);
}
if (mode === 'marker-flood') {
  for (let index = 0; index < 300; index += 1) console.log(`TEST_PASS item-${index}`);
  console.log('TEST_DONE');
}
if (mode === 'long-marker') {
  console.log(`TEST_FAIL ${'x'.repeat(70 * 1024)}:tail`);
  console.log('TEST_DONE');
}
if (mode === 'backpressure') {
  const payload = '界🙂'.repeat(8 * 1024);
  for (let index = 0; index < 24; index += 1) {
    const stream = index % 2 === 0 ? process.stdout : process.stderr;
    stream.write(`${index % 2 === 0 ? 'stdout' : 'stderr'}-${index}:${payload}\n`);
  }
  console.log('TEST_PASS backpressure');
  console.log('TEST_DONE');
}
if (mode === 'local-secret') {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  (async () => {
    const protectedRoot = process.env.MANA_TEST_PROTECTED_USER_DATA_ROOT;
    const isolatedRoot = process.env.MANA_USER_DATA_ROOT;
    assert.ok(protectedRoot, 'the fixture requires a protected pre-existing user directory');
    assert.equal(isolatedRoot, process.env.MANA_TEST_EXPECTED_USER_DATA_ROOT, 'the managed runner replaces the inherited user directory');
    assert.notEqual(isolatedRoot, protectedRoot);
    assert.equal(process.env.MANA_AUTOMATED_TEST, '1');
    assert.equal(process.env.NODE_ENV, 'test');

    const secrets = require('../../src/main/store/secrets');
    assert.equal(secrets.automatedTestStorageEnabled(), true);
    assert.equal(secrets.isAvailable(), true, 'local credential storage must not depend on an OS credential service');
    await secrets.setSecret('test:e2e-provider', 'fixture-only');
    const status = await secrets.getSecretStatus('test:e2e-provider');
    assert.equal(status.readable, true);
    assert.equal(status.value, 'fixture-only');
    const stored = JSON.parse(fs.readFileSync(path.join(isolatedRoot, 'secrets.json'), 'utf8'));
    assert.equal(stored.records['test:e2e-provider'].localOnly, true);
    assert.equal(fs.existsSync(path.join(protectedRoot, 'secrets.json')), false);
    console.log('TEST_PASS local-secret-isolation');
    console.log('TEST_DONE');
  })().catch((error) => {
    console.error(`TEST_FAIL local-secret-isolation: ${error.stack || error}`);
    console.log('TEST_DONE');
    process.exitCode = 1;
  });
}
