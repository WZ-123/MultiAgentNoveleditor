'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { parse } = require('espree');
const { auditSource } = require('../scripts/code-quality-audit');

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
