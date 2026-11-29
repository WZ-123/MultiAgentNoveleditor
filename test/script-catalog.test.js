'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');

const root = path.resolve(__dirname, '..');
const catalogs = ['test', 'maintenance'];
const words = ['file with spaces.json', 'author\'s "draft"', '', '%PATH% | & ^ !', '两行\n内容', 'C:\\sample folder\\'];

const spawnMock = mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
try {
  const { runCatalog } = require('../scripts/run-script-catalog');
  for (const catalog of catalogs) {
    const { scripts } = require(path.join(root, `${catalog}-scripts.json`));
    for (const name of Object.keys(scripts)) {
      spawnMock.mock.resetCalls();
      assert.equal(runCatalog(scripts, 'catalog', [name, '--', ...words]), 0, name);
      const [program, args, options] = spawnMock.mock.calls.at(-1).arguments;
      assert.equal(program, process.execPath, name);
      assert.equal(options.shell, false, name);
      assert.deepEqual(args.slice(-words.length), words, name);
    }
  }
} finally {
  spawnMock.mock.restore();
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-script-catalog-'));
try {
  const fixtureScripts = path.join(temporary, 'scripts');
  fs.mkdirSync(fixtureScripts);
  fs.copyFileSync(path.join(root, 'scripts', 'run-script-catalog.js'), path.join(fixtureScripts, 'run-script-catalog.js'));
  fs.writeFileSync(path.join(temporary, 'fixture.cjs'), `
    const [action, ...extra] = process.argv.slice(2);
    if (action === 'first') process.exit(extra.length ? 42 : 0);
    if (action === 'fail') process.exit(17);
    console.log(JSON.stringify(extra));
    process.exitCode = 23;
  `);

  for (const catalog of catalogs) {
    const filename = `run-${catalog}-script.js`;
    const runner = path.join(fixtureScripts, filename);
    fs.copyFileSync(path.join(root, 'scripts', filename), runner);
    fs.writeFileSync(path.join(temporary, `${catalog}-scripts.json`), JSON.stringify({ scripts: {
      forward: 'node fixture.cjs first && node fixture.cjs last',
      failure: 'node fixture.cjs fail && node fixture.cjs last',
      shell: 'printf ignored | cat > /dev/null; node fixture.cjs last',
    } }));
    const options = { cwd: temporary, encoding: 'utf8', windowsHide: true };
    const result = childProcess.spawnSync(process.execPath, [runner, 'forward', '--', ...words], options);
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), words);
    const failed = childProcess.spawnSync(process.execPath, [runner, 'failure'], options);
    assert.equal(failed.status, 17, failed.stderr);
    assert.equal(failed.stdout, '');
    if (process.platform !== 'win32') {
      const fallback = childProcess.spawnSync(process.execPath, [runner, 'shell', ...words], options);
      assert.equal(fallback.status, 23, fallback.stderr);
      assert.deepEqual(JSON.parse(fallback.stdout), words);
    }
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}

const releaseWorkflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
const preflight = releaseWorkflow.match(/^  security-preflight:\r?\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m);
assert.ok(preflight, 'security-preflight job');
const preflightCommands = [...preflight[1].matchAll(/^      - run: (.+)$/gm)].map((match) => match[1]);
const prepare = 'npm test -- prepare:codex-runtime';
const verify = 'node scripts/run-maintenance-script.js verify:codex-runtime-package -- --launch=true';
const unit = 'npm test -- test:unit';
for (const [catalog, key] of [['test', 'prepare:codex-runtime'], ['maintenance', 'verify:codex-runtime-package'], ['test', 'test:unit']]) {
  const { scripts } = require(path.join(root, `${catalog}-scripts.json`));
  assert.equal(typeof scripts[key], 'string', key);
}
assert.equal(preflightCommands.filter((command) => command === prepare).length, 1, prepare);
assert.ok(preflightCommands.indexOf(prepare) < preflightCommands.indexOf(verify), 'prepare before verification');
assert.ok(preflightCommands.indexOf(verify) < preflightCommands.indexOf(unit), 'verification before unit');

console.log('script catalogs: argv, exit status and failed prefix verified');
