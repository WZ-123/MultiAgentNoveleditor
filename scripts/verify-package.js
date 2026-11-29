#!/usr/bin/env node
'use strict';

/**
 * Verify packaged app structure and provide the shared ASAR verification used
 * by local Windows, packaged-runtime, and release checks.
 */

const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const asar = require('@electron/asar');

const ROOT = path.resolve(__dirname, '..');
const asarPath = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');

function verifyAsarFileList(fileList) {
  const files = fileList.map((file) => file.replaceAll('\\', '/'));
  const required = [
    '/main.js',
    '/preload.js',
    '/dist/index.html',
    '/mcp-server-entry.js',
    '/src/main/codex-runtime/codexSessionService.js',
    '/src/main/mcp/mutationService.js',
    '/node_modules/json5/package.json',
  ];
  for (const file of required) assert.ok(files.includes(file), `ASAR is missing ${file}`);

  const invalidDist = files.filter((file) => (
    file.startsWith('/dist/')
    && file !== '/dist/index.html'
    && file !== '/dist/assets'
    && !file.startsWith('/dist/assets/')
  ));
  assert.deepEqual(invalidDist, [], `ASAR contains dist entries outside the renderer allowlist: ${invalidDist.join(', ')}`);
  assert.ok(
    files.some((file) => file.startsWith('/dist/assets/') && file.length > '/dist/assets/'.length),
    'ASAR is missing renderer assets below /dist/assets/'
  );

  const forbidden = files.filter((file) => (
    file.startsWith('/test/')
    || file.startsWith('/scripts/')
    || file.startsWith('/knowledge-base/')
    || file.startsWith('/qa-screenshots/')
    || file.includes('/.dev.vars')
    || file.includes('/src/main/runtime/')
    || file.includes('/src/main/harness-v3/')
    || file.includes('/src/main/responses-gateway/')
    || file.includes('/src/main/domain-runtime/')
    || /fault[-_]?injection/iu.test(file)
  ));
  assert.deepEqual(forbidden, [], `ASAR contains development-only files: ${forbidden.join(', ')}`);
  return { fileCount: files.length };
}

function verifyAsar(resourcesRoot) {
  const appAsar = path.join(resourcesRoot, 'app.asar');
  assert.ok(fs.existsSync(appAsar), 'app.asar is missing');
  const { fileCount } = verifyAsarFileList(asar.listPackage(appAsar));
  return { appAsar, fileCount };
}

function main() {
  let failed = 0;
  function check(name, ok) {
    console.log(`${ok ? '  OK' : ' FAIL'}  ${name}`);
    if (!ok) failed++;
  }

  console.log('=== Packaged App Verification ===');
  check('app.asar exists', fs.existsSync(asarPath));
  check('MultiAgentNovelAssistant.exe exists', fs.existsSync(path.join(ROOT, 'dist', 'win-unpacked', 'MultiAgentNovelAssistant.exe')));
  try {
    const { fileCount } = verifyAsar(path.dirname(asarPath));
    check(`ASAR structure and contents are valid (${fileCount} entries)`, true);
  } catch (error) {
    check(`ASAR structure and contents are valid (${error.message})`, false);
  }

  console.log(`\n=== ${failed === 0 ? 'ALL CHECKS PASSED' : failed + ' CHECK(S) FAILED'} ===`);
  return failed > 0 ? 1 : 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { main, verifyAsar, verifyAsarFileList };
