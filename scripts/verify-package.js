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
const { readImports } = require('./check-architecture');

const ROOT = path.resolve(__dirname, '..');
const asarPath = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');
const hostEntries = ['/main.js', '/preload.js', '/mcp-server-entry.js'];
const commonJsExtensions = ['.js', '.json', '.node'];

function verifyNormalizedAsarFiles(files) {
  const required = [
    ...hostEntries,
    '/package.json',
    '/dist/index.html',
    '/src/main/codex-runtime/codexSessionService.js',
    '/src/main/mcp/mutationService.js',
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

function verifyAsarFileList(fileList) {
  return verifyNormalizedAsarFiles(fileList.map((file) => file.replaceAll('\\', '/')));
}

function localRendererPath(reference) {
  const normalized = reference.trim().replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('#') || normalized.startsWith('//') || /^[a-z][a-z\d+.-]*:/iu.test(normalized)) {
    return null;
  }
  const pathname = normalized.split(/[?#]/u)[0];
  if (!pathname) return null;
  try {
    return path.posix.resolve('/dist', decodeURIComponent(pathname));
  } catch {
    return path.posix.resolve('/dist', pathname);
  }
}

function rendererResources(html) {
  const resources = new Set();
  let localScripts = 0;
  const tags = html.replace(/<!--[\s\S]*?-->/gu, '').matchAll(/<(script|link)\b[^>]*>/giu);
  for (const tag of tags) {
    const attributes = new Map();
    for (const attribute of tag[0].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu)) {
      attributes.set(attribute[1].toLowerCase(), attribute[2] ?? attribute[3] ?? attribute[4]);
    }
    if (tag[1].toLowerCase() === 'script') {
      const resource = localRendererPath(attributes.get('src') || '');
      if (resource) {
        localScripts++;
        resources.add(resource);
      }
      continue;
    }
    const relations = (attributes.get('rel') || '').toLowerCase().split(/\s+/u);
    if (relations.some((rel) => ['stylesheet', 'modulepreload', 'preload', 'icon', 'manifest'].includes(rel))) {
      const resource = localRendererPath(attributes.get('href') || '');
      if (resource) resources.add(resource);
    }
  }
  assert.ok(localScripts > 0, 'dist/index.html does not reference a local script');
  return resources;
}

function assertArchivedFile(appAsar, files, file) {
  assert.ok(files.has(file), `ASAR is missing ${file}`);
  const stat = asar.statFile(appAsar, file.slice(1));
  assert.ok(!stat.files, `ASAR entry is not a file: ${file}`);
}

function isArchivedFile(appAsar, files, file) {
  return files.has(file) && !asar.statFile(appAsar, file.slice(1)).files;
}

function resolveArchivedFile(appAsar, files, target, extensions = ['', ...commonJsExtensions]) {
  for (const extension of extensions) {
    if (isArchivedFile(appAsar, files, target + extension)) return target + extension;
  }
  return null;
}

function resolveCommonJsArchiveFile(appAsar, files, target, directoryOnly = false) {
  if (!directoryOnly) {
    const file = resolveArchivedFile(appAsar, files, target);
    if (file) return file;
  }

  const packageFile = path.posix.join(target, 'package.json');
  if (isArchivedFile(appAsar, files, packageFile)) {
    const manifest = JSON.parse(asar.extractFile(appAsar, packageFile.slice(1)).toString('utf8'));
    if (typeof manifest.main === 'string' && manifest.main) {
      const mainTarget = path.posix.resolve(target, manifest.main);
      const mainFile = resolveArchivedFile(appAsar, files, mainTarget);
      if (mainFile) return mainFile;
      const mainIndex = resolveArchivedFile(
        appAsar,
        files,
        path.posix.join(mainTarget, 'index'),
        commonJsExtensions
      );
      if (mainIndex) return mainIndex;
    }
  }
  return resolveArchivedFile(
    appAsar,
    files,
    path.posix.join(target, 'index'),
    commonJsExtensions
  );
}

function archivedImportTarget(importer, name, commonjs) {
  let reference = name;
  if (!commonjs) {
    reference = reference.split(/[?#]/u)[0];
    try {
      reference = decodeURIComponent(reference);
    } catch {
      return null;
    }
  }
  return path.posix.resolve(path.posix.dirname(importer), reference);
}

function verifyArchivedImports(appAsar, files) {
  const archivedSources = [...files].filter((file) => (
    /^\/src\/(?:main|domain)\/.*\.(?:js|cjs|mjs)$/u.test(file)
  ));
  for (const file of new Set([...hostEntries, ...archivedSources])) {
    const source = asar.extractFile(appAsar, file.slice(1)).toString('utf8');
    for (const { name, commonjs } of readImports(source, file)) {
      const relative = name.startsWith('./') || name.startsWith('../')
        || (commonjs && (name === '.' || name === '..'));
      if (!relative) continue;
      if (file === '/main.js' && name.startsWith('./test/')) continue;
      const target = archivedImportTarget(file, name, commonjs);
      let resolved = null;
      if (target) {
        const directoryOnly = commonjs
          && (name.endsWith('/') || name === '.' || name === '..');
        resolved = commonjs
          ? resolveCommonJsArchiveFile(appAsar, files, target, directoryOnly)
          : (isArchivedFile(appAsar, files, target) ? target : null);
      }
      assert.ok(
        resolved,
        `ASAR unresolved relative import in ${file}: ${name} (resolved ${target || name})`
      );
    }
  }
}

function verifyAsar(resourcesRoot) {
  const appAsar = path.join(resourcesRoot, 'app.asar');
  assert.ok(fs.existsSync(appAsar), 'app.asar is missing');
  const fileList = asar.listPackage(appAsar);
  const normalizedFiles = fileList.map((file) => file.replaceAll('\\', '/'));
  const { fileCount } = verifyNormalizedAsarFiles(normalizedFiles);
  const files = new Set(normalizedFiles);
  const manifest = JSON.parse(asar.extractFile(appAsar, 'package.json').toString('utf8'));
  const html = asar.extractFile(appAsar, 'dist/index.html').toString('utf8');

  for (const dependency of Object.keys(manifest.dependencies || {})) {
    assertArchivedFile(appAsar, files, `/node_modules/${dependency}/package.json`);
  }
  for (const resource of rendererResources(html)) assertArchivedFile(appAsar, files, resource);
  verifyArchivedImports(appAsar, files);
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
