#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function safeLabel(value) {
  return String(value || 'electron-case').toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'electron-case';
}

function terminateProcessTree(child, signal = 'SIGTERM') {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', signal === 'SIGKILL' ? '/F' : ''], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

const MAX_MARKER_LINE_LENGTH = 64 * 1024;
const MAX_MARKERS_PER_KIND = 256;

function createMarkerScanner(onLine = () => {}, sharedMarkers) {
  const markers = sharedMarkers || { passed: [], failed: [], summaries: [], done: false, screenshots: [] };
  let pendingLine = '';
  let nonWhitespaceTail = false;

  function inspectLine(rawLine, hasNonWhitespaceTail = false) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    let marker = false;
    for (const [prefix, key] of [['TEST_PASS', 'passed'], ['TEST_FAIL', 'failed'], ['TEST_SUMMARY', 'summaries'], ['TEST_SCREENSHOT', 'screenshots']]) {
      if (!line.startsWith(prefix)) continue;
      marker = true;
      if (markers[key].length < MAX_MARKERS_PER_KIND) markers[key].push(line.slice(prefix.length).trim());
    }
    if (!hasNonWhitespaceTail && line.trim() === 'TEST_DONE') {
      marker = true;
      markers.done = true;
    }
    onLine({ marker, terminal: markers.done || line.startsWith('TEST_SUMMARY') });
  }

  function append(text) {
    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset);
      const end = newline === -1 ? text.length : newline;
      const remaining = MAX_MARKER_LINE_LENGTH - pendingLine.length;
      const keptEnd = Math.min(end, offset + remaining);
      if (remaining > 0) pendingLine += text.slice(offset, keptEnd);
      if (keptEnd < end && /\S/u.test(text.slice(keptEnd, end))) nonWhitespaceTail = true;
      if (newline !== -1) {
        inspectLine(pendingLine, nonWhitespaceTail);
        pendingLine = '';
        nonWhitespaceTail = false;
      }
      offset = newline === -1 ? text.length : newline + 1;
    }
  }

  return {
    markers,
    append,
    finish() { if (pendingLine) inspectLine(pendingLine, nonWhitespaceTail); },
  };
}

function parseMarkers(output) {
  const scanner = createMarkerScanner();
  scanner.append(String(output || ''));
  scanner.finish();
  return scanner.markers;
}

async function runManagedCase(options = {}) {
  const label = safeLabel(options.label);
  const diagnosticId = options.diagnosticId || `diag-${randomUUID()}`;
  const tempRoot = options.tempRoot || fs.mkdtempSync(path.join(os.tmpdir(), `mana-${label}-`));
  const userDataRoot = options.userDataRoot || path.join(tempRoot, 'user-data');
  const artifactRoot = options.artifactRoot || path.join(ROOT, 'artifacts', 'test-runs');
  fs.mkdirSync(userDataRoot, { recursive: true });
  fs.mkdirSync(artifactRoot, { recursive: true });
  const logPath = path.join(artifactRoot, `${label}-${diagnosticId}.log`);
  const log = fs.createWriteStream(logPath, { flags: 'w', mode: 0o600 });
  const startedAt = Date.now();
  const env = {
    ...process.env,
    ...options.env,
    MANA_USER_DATA_ROOT: userDataRoot,
    MANA_AUTOMATED_TEST: '1',
    MANA_TEST_DIAGNOSTIC_ID: diagnosticId,
    NODE_ENV: 'test',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const executable = options.executable;
  if (!executable) throw new Error('runManagedCase requires executable');
  const args = Array.isArray(options.args) ? options.args.map(String) : [];
  const child = spawn(executable, args, {
    cwd: options.cwd || ROOT,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let phase = 'startup';
  let timedOut = false;
  let settled = false;
  let teardownTimer = null;
  let logBackpressure = false;
  const startupTimeoutMs = Math.max(100, Number(options.startupTimeoutMs) || 45_000);
  const testTimeoutMs = Math.max(100, Number(options.testTimeoutMs) || 180_000);
  const teardownTimeoutMs = Math.max(100, Number(options.teardownTimeoutMs) || 10_000);

  const onMarkerLine = ({ marker, terminal }) => {
    if (phase === 'startup' && marker) {
      phase = 'test';
      clearTimeout(activeTimer);
      activeTimer = setTimeout(() => timeout('test'), testTimeoutMs);
    }
    if (phase === 'test' && terminal) {
      phase = 'teardown';
      clearTimeout(activeTimer);
      if (!teardownTimer) teardownTimer = setTimeout(() => timeout('teardown'), teardownTimeoutMs);
    }
  };
  const stdoutScanner = createMarkerScanner(onMarkerLine);
  const stderrScanner = createMarkerScanner(onMarkerLine, stdoutScanner.markers);
  const writeLog = (text) => {
    if (!text) return;
    if (log.write(text) || logBackpressure) return;
    logBackpressure = true;
    child.stdout.pause();
    child.stderr.pause();
    log.once('drain', () => {
      logBackpressure = false;
      child.stdout.resume();
      child.stderr.resume();
    });
  };
  child.stdout.on('data', (text) => {
    stdoutScanner.append(text);
    writeLog(text);
  });
  child.stderr.on('data', (text) => {
    stderrScanner.append(text);
    writeLog(text);
  });

  const timeout = (timeoutPhase) => {
    if (settled) return;
    timedOut = true;
    phase = timeoutPhase;
    writeLog(`\nTEST_RUNNER_TIMEOUT phase=${timeoutPhase} diagnosticId=${diagnosticId}\n`);
    terminateProcessTree(child, 'SIGTERM');
    setTimeout(() => terminateProcessTree(child, 'SIGKILL'), 2_000).unref();
  };
  let activeTimer = setTimeout(() => timeout('startup'), startupTimeoutMs);

  const result = await new Promise((resolve) => {
    let spawnError = null;
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (exitCode, signal) => resolve({ exitCode, signal, spawnError }));
  });
  stdoutScanner.finish();
  stderrScanner.finish();
  settled = true;
  clearTimeout(activeTimer);
  if (teardownTimer) clearTimeout(teardownTimer);
  await new Promise((resolve) => log.end(resolve));

  const markers = stdoutScanner.markers;
  const terminalMarker = markers.done || markers.summaries.length > 0;
  const ok = !timedOut
    && !result.spawnError
    && result.exitCode === 0
    && markers.failed.length === 0
    && (options.requireMarkers === false || (markers.passed.length > 0 && terminalMarker));
  const receipt = {
    schemaVersion: 2,
    label,
    diagnosticId,
    command: [executable, ...args].join(' '),
    phase: ok ? 'completed' : phase,
    status: ok ? 'passed' : timedOut ? 'timed_out' : 'failed',
    exitCode: result.exitCode,
    signal: result.signal,
    durationMs: Date.now() - startedAt,
    markers,
    logPath,
    userDataRoot,
    errorCode: timedOut ? `${phase}_timeout` : result.spawnError ? 'spawn_failed' : result.exitCode !== 0 ? 'process_failed' : markers.failed.length ? 'assertion_failed' : !terminalMarker ? 'terminal_marker_missing' : '',
    message: timedOut
      ? `${phase} 阶段超时，进程树已终止。`
      : result.spawnError?.message || markers.failed[0] || (result.exitCode !== 0 ? `Electron exited with code ${result.exitCode}` : !terminalMarker ? '测试进程没有输出终态标记。' : ''),
  };

  const keep = !ok && options.keepUserDataOnFailure !== false;
  if (!keep) fs.rmSync(tempRoot, { recursive: true, force: true });
  return receipt;
}

async function runElectronCase(options = {}) {
  const electronExecutable = options.electronExecutable || require('electron');
  const appRoot = options.appRoot || ROOT;
  const flags = Array.isArray(options.flags) ? options.flags : [options.flag].filter(Boolean);
  return runManagedCase({
    ...options,
    executable: electronExecutable,
    args: [appRoot, '--no-sandbox', ...flags],
    cwd: appRoot,
  });
}

module.exports = {
  parseMarkers,
  runElectronCase,
  runManagedCase,
  safeLabel,
  terminateProcessTree,
};
