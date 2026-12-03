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

const unitSpawnMock = mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
try {
  require('../scripts/run-unit-tests');
  const unitTests = unitSpawnMock.mock.calls.map(call => call.arguments[1][0]);
  for (const filename of ['test/electron-e2e-local-secret-regression.test.js', 'test/license-session-manager-regression.test.js', 'test/release-public-config-regression.test.js']) {
    assert.equal(unitTests.filter(test => test === filename).length, 1, `${filename} is registered once in the main unit suite`);
  }
} finally {
  unitSpawnMock.mock.restore();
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

const parsedReleaseWorkflow = require('js-yaml').load(releaseWorkflow);
const e2eJob = parsedReleaseWorkflow.jobs?.['e2e-five-platform'];
assert.ok(e2eJob, 'e2e-five-platform job');
const matrixInclude = e2eJob.strategy?.matrix?.include;
assert.ok(Array.isArray(matrixInclude), 'native matrix include is a YAML sequence');
const expectedNativePairs = [
  'macos-15/darwin-arm64',
  'windows-2025/win32-x64',
  'windows-11-arm/win32-arm64',
  'ubuntu-24.04/linux-x64',
  'ubuntu-24.04-arm/linux-arm64',
];
assert.equal(matrixInclude.length, expectedNativePairs.length, 'five distinct native matrix targets');
const nativePairs = matrixInclude.map((entry) => `${entry.os}/${entry.target}`);
const nativeTargets = matrixInclude.map((entry) => entry.target);
assert.equal(new Set(nativePairs).size, nativePairs.length, 'native matrix OS/target pairs are unique');
assert.equal(new Set(nativeTargets).size, nativeTargets.length, 'native matrix targets are unique');
assert.deepEqual(new Set(nativePairs), new Set(expectedNativePairs), 'exact five native OS/target pairs');
assert.equal(e2eJob['runs-on'], '${{ matrix.os }}', 'native UI job runs on each matrix OS');
const e2eSteps = e2eJob.steps;
assert.ok(Array.isArray(e2eSteps), 'native UI job steps');
const { scripts: testScripts } = require(path.join(root, 'test-scripts.json'));
assert.equal(testScripts['test:ui-e2e'], 'npx vite build && node scripts/run-codex-native-ui-e2e.js', 'native UI catalog resolution');
assert.ok(fs.existsSync(path.join(root, 'scripts/run-codex-native-ui-e2e.js')), 'native UI runner exists');
const linuxStep = e2eSteps.find((step) => step.name === 'Run Electron native UI E2E on Linux');
assert.ok(linuxStep, 'Linux native UI step');
assert.equal(linuxStep.if, "runner.os == 'Linux'", 'Linux native UI condition');
assert.equal(linuxStep.run, 'xvfb-run -a npm test -- test:ui-e2e -- --release', 'Linux native UI command');
const nonLinuxStep = e2eSteps.find((step) => step.name === 'Run Electron native UI E2E');
assert.ok(nonLinuxStep, 'non-Linux native UI step');
assert.equal(nonLinuxStep.if, "runner.os != 'Linux'", 'non-Linux native UI condition');
assert.equal(nonLinuxStep.run, 'npm test -- test:ui-e2e -- --release', 'non-Linux native UI command');
const targetVerificationIndex = e2eSteps.findIndex((step) => step.name === 'Verify native runner target');
const cachePreparationIndex = e2eSteps.findIndex((step) => step.run === 'npm test -- prepare:codex-runtime');
assert.notEqual(targetVerificationIndex, -1, 'native runner target verification step');
assert.ok(cachePreparationIndex > targetVerificationIndex, 'host target is verified before runtime cache preparation');
const targetVerification = e2eSteps[targetVerificationIndex].run;
assert.ok(targetVerification.includes('process.platform') && targetVerification.includes('process.arch'), 'host target verification uses the actual process platform and architecture');
assert.ok(targetVerification.includes('${{ matrix.target }}'), 'host target is compared with the matrix target');
assert.equal(e2eJob.env?.MANA_NATIVE_UI_EVIDENCE_DIR, '${{ github.workspace }}/artifacts/qa/native-ui', 'workspace-native job evidence directory');
const uploadSteps = e2eSteps.filter((step) => step.uses === 'actions/upload-artifact@v4');
assert.equal(uploadSteps.length, 1, 'one native UI artifact upload');
const uploadStep = uploadSteps[0];
assert.equal(uploadStep.if, 'always()', 'native UI diagnostics upload after failures');
assert.equal(uploadStep.with?.path, '${{ env.MANA_NATIVE_UI_EVIDENCE_DIR }}', 'artifact upload uses the job evidence directory');
assert.equal(uploadStep.with?.['if-no-files-found'], 'error', 'missing native UI evidence fails the upload');
assert.equal(uploadStep.with?.name, 'e2e-${{ matrix.target }}', 'target artifact names retained');
const packageAndVerifyNeeds = parsedReleaseWorkflow.jobs?.['package-and-verify']?.needs;
const normalizedPackageAndVerifyNeeds = Array.isArray(packageAndVerifyNeeds) ? packageAndVerifyNeeds : [packageAndVerifyNeeds];
assert.ok(normalizedPackageAndVerifyNeeds.includes('e2e-five-platform'), 'package-and-verify depends on all five native UI targets');

console.log('script catalogs: argv, exit status and failed prefix verified');
