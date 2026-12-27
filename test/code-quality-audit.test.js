'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parse } = require('espree');
const { auditSource, auditTree } = require('../scripts/code-quality-audit');

test('moving dataTabLabel below the actual editorTabs initialization reintroduces the historical error', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } });
  const statements = ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'App').body.body;
  const declaration = name => statements.find(node => node.type === 'VariableDeclaration' && node.declarations[0].id.name === name);
  const label = declaration('dataTabLabel'), tabs = declaration('editorTabs');
  assert.ok(label.end < tabs.start);
  assert.deepEqual(auditSource(source), []);
  const moved = source.slice(0, label.start) + source.slice(label.end, tabs.end) + '\n'
    + source.slice(label.start, label.end) + source.slice(tabs.end);
  const issues = auditSource(moved);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, 'TDZ');
  assert.match(issues[0].message, /"dataTabLabel"/);
});

test('tracks lexical bindings and synchronous array callbacks without executing closures returned to React', () => {
  const source = `
    import * as React from 'react';
    import {useMemo as memo, useEffect, useCallback} from 'react';
    function Component(rows) {
      const first = memo(() => rows.filter(item => item.active).map(row => label(row)), []);
      const second = React.useMemo(() => ({label: rows.label}), []);
      const third = React.useMemo(() => rows.map(label => label), []);
      const fourth = React.useMemo(() => () => label(rows[0]), []);
      useEffect(() => label(rows[0]), []);
      useCallback(() => label(rows[0]), []);
      memo(() => laterFunction(), []);
      const label = row => row.id;
      function laterFunction() { return rows[0]; }
      return first;
    }
    function Other(useMemo) {
      useMemo(() => local, []);
      const local = 1;
    }`;
  const issues = auditSource(source);
  assert.deepEqual(issues.map(issue => [issue.line, issue.type]), [[5, 'TDZ']]);
  assert.match(issues[0].message, /"label"/);
});

test('JSX observes component and member bindings, keeps the automatic runtime and ignores native tags', () => {
  const source = `
    import React from 'react';
    import {Avatar as Face, Unused, div, Icon} from './ui';
    import * as ui from './ui';
    function Screen(Icon) {
      return <><Face/><ui.Panel.Icon/><div><Icon/></div></>;
    }`;
  const issues = auditSource(source);
  assert.deepEqual(issues.map(issue => issue.type), Array(4).fill('UNUSED_IMPORT'));
  assert.deepEqual(issues.map(issue => /"([^"]+)"/.exec(issue.message)[1]), ['React', 'Unused', 'div', 'Icon']);
  assert.equal(auditSource('const =')[0].type, 'PARSE');
});

test('audits top-level returns according to entry, extension and host directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-quality-inventory-'));
  try {
    const sources = {
      'main.js': 'return;',
      'preload.js': 'return;',
      'mcp-server-entry.js': 'return;',
      'relay-worker/src/invalid.js': 'return;',
      'relay-worker/src/valid.cjs': 'return;',
      'src/domain/data.json': 'not JavaScript',
      'src/domain/invalid.js': 'return;',
      'src/invalid.jsx': 'return;',
      'src/main/invalid.mjs': 'return;',
      'src/main/valid.js': 'return;',
    };
    for (const [file, content] of Object.entries(sources)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    const issues = auditTree(root);
    assert.deepEqual(issues.map(issue => [issue.file, issue.type]), [
      ['relay-worker/src/invalid.js', 'PARSE'],
      ['domain/invalid.js', 'PARSE'],
      ['invalid.jsx', 'PARSE'],
      ['main/invalid.mjs', 'PARSE'],
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CommonJS reports unread bindings even when the same module or a shadowing name is used', () => {
  const source = `
    const quotaTarget = require('./storageQuota');
    const { getQuotaTarget, oldName: unused } = require('./storageQuota');
    const stale = require('node:fs').promises;
    function read(quotaTarget) { return getQuotaTarget(quotaTarget); }
    module.exports = read;`;
  const issues = auditSource(source, { allowTopLevelReturn: true });
  assert.deepEqual(issues.map(issue => [issue.line, issue.type, issue.message]), [
    [2, 'UNUSED_IMPORT', 'imported "quotaTarget" is never used'],
    [3, 'UNUSED_IMPORT', 'imported "unused" is never used'],
    [4, 'UNUSED_IMPORT', 'imported "stale" is never used'],
  ]);
});

test('CommonJS respects side effects, lexical require, exports, rest exclusions and JSX', () => {
  const source = `
    require('./register');
    const { privateKey, ...publicApi } = require('./api');
    const Panel = require('./panel');
    function load(require) { const local = require('./local'); }
    const dynamic = require(path);
    module.exports = { publicApi, render: () => <Panel/> };`;
  assert.deepEqual(auditSource(source, { allowTopLevelReturn: true }), []);
  assert.deepEqual(auditSource("const local = require('./local');"), []);
});

test('public event producers send through clientEvents, with Electron bindings resolved by scope', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-event-owners-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const direct = "for (const wc of require('electron').webContents.getAllWebContents()) wc.send(channel, data);";
  const sources = {
    'main.js': direct,
    'preload.js': '',
    'mcp-server-entry.js': '',
    'src/main/events/clientEvents.js': direct,
    'src/main/events/importCompletion.js': direct,
    'src/main/store/history.js': `
      const { webContents: windows } = require('electron');
      windows.getAllWebContents().forEach(wc => wc.send(channel, data));
      function local(windows) { windows.getAllWebContents().forEach(wc => wc.send('other')); }`,
    'src/main/ipc/notify.js': `
      const electron = require('electron');
      const all = electron.webContents?.getAllWebContents();
      for (const wc of all ?? []) { if (!wc.isDestroyed()) wc.send('changed'); }`,
    'src/main/ipc/update.mjs': `
      import { webContents as contents } from 'electron/main';
      contents.getAllWebContents().map(window => window.send('changed'));`,
    'src/main/ipc/target.js': `
      const { webContents } = require('electron');
      const count = webContents.getAllWebContents().length;
      webContents.getAllWebContents().find(wc => wc.id === id)?.send('target');
      event.senderFrame.send('mana:task:progress', progress);
      for (const wc of webContents.getAllWebContents()) log(wc.id);
      function injected(require) { ${direct} }
      function local() { const { webContents } = require('./other'); for (const wc of webContents.getAllWebContents()) wc.send('other'); }`,
    'src/main/other/notify.js': direct,
  };
  for (const [file, content] of Object.entries(sources)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const issues = auditTree(root);
  assert.deepEqual(issues.map(issue => [issue.file, issue.line, issue.type]), [
    ['main/events/importCompletion.js', 1, 'DIRECT_BROADCAST'],
    ['main/ipc/notify.js', 4, 'DIRECT_BROADCAST'],
    ['main/ipc/update.mjs', 3, 'DIRECT_BROADCAST'],
    ['main/store/history.js', 3, 'DIRECT_BROADCAST'],
  ]);
  for (const issue of issues) assert.match(issue.message, /events\/clientEvents\.js/);
});
