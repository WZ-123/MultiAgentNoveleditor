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
