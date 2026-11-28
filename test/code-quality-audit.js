#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');
const { buildGraph, cyclicEdges } = require('../scripts/check-architecture');

const arrayCallbacks = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort', 'toSorted']);
const hooks = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect']);

function binding(source, identifier) {
  for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
}

function reactHook(source, callee) {
  const member = callee.type === 'MemberExpression' && !callee.computed;
  const base = member ? callee.object : callee;
  if (base.type !== 'Identifier') return;
  const definition = binding(source, base)?.defs[0];
  if (definition?.type !== 'ImportBinding' || definition.parent.source.value !== 'react') return;
  if (member && ['ImportNamespaceSpecifier', 'ImportDefaultSpecifier'].includes(definition.node.type)) return callee.property.name;
  if (!member && definition.node.type === 'ImportSpecifier') return definition.node.imported.name;
}

// Only cross callbacks whose bodies run during the current evaluation. JSX
// handlers, effects, timers and functions returned by a memo run later.
function hookDuringInitialization(source, reference, variable) {
  const owner = variable.scope.variableScope.block;
  let hook;
  for (let node = reference.identifier; node && node !== owner; node = node.parent) {
    if (node.type === 'CallExpression') {
      const name = reactHook(source, node.callee);
      if (hooks.has(name)) hook = name;
    }
    if (!['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(node.type)) continue;
    const call = node.parent;
    if (node.async || node.generator || call.type !== 'CallExpression') return;
    if (call.callee === node) continue;
    if (call.arguments[0] !== node) return;
    if (reactHook(source, call.callee) === 'useMemo') continue;
    if (call.callee.type !== 'MemberExpression' || call.callee.computed || !arrayCallbacks.has(call.callee.property.name)) return;
  }
  return hook;
}

const bindingRule = {
  meta: { messages: {
    TDZ: '{{hook}} reads "{{name}}" before its declaration is initialized at line {{line}}',
    UNUSED_IMPORT: 'imported "{{name}}" is never used',
  } },
  create(context) {
    const source = context.sourceCode;
    const jsxBindings = new Set();
    return {
      JSXOpeningElement(node) {
        let name = node.name;
        while (name.type === 'JSXMemberExpression') name = name.object;
        if (name.type !== 'JSXIdentifier' || (node.name === name && /^[a-z]/.test(name.name))) return;
        jsxBindings.add(binding(source, name));
      },
      'Program:exit'() {
        for (const scope of source.scopeManager.scopes) {
          for (const variable of scope.variables) {
            const def = variable.defs[0];
            if (!def) continue;
            if (def.type === 'ImportBinding' && !variable.references.length && !jsxBindings.has(variable)) {
              context.report({ node: def.name, messageId: 'UNUSED_IMPORT', data: { name: variable.name } });
            }
            if (def.type !== 'ClassName' && !(def.type === 'Variable' && ['const', 'let'].includes(def.parent.kind))) continue;
            for (const reference of variable.references) {
              if (!reference.isRead() || reference.identifier.range[0] >= def.node.range[1]) continue;
              const hook = hookDuringInitialization(source, reference, variable);
              if (hook) context.report({ node: reference.identifier, messageId: 'TDZ',
                data: { hook, name: variable.name, line: def.name.loc.start.line } });
            }
          }
        }
      },
    };
  },
};

const linter = new Linter();
function auditSource(content) {
  return linter.verify(content, {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { mana: { rules: { bindings: bindingRule } } },
    rules: { 'mana/bindings': 'error' },
  }, { allowInlineConfig: false }).map(message => ({ line: message.line, type: message.messageId || 'PARSE', message: message.message }));
}

function auditTree(root = path.resolve(__dirname, '..')) {
  const src = path.join(root, 'src');
  const issues = [];
  for (const file of fs.readdirSync(src, { recursive: true }).filter(file => /\.(cjs|mjs|js|jsx)$/.test(file)).sort()) {
    const content = fs.readFileSync(path.join(src, file), 'utf8');
    for (const issue of auditSource(content)) issues.push({ file, ...issue });
  }
  if (!issues.some(issue => issue.type === 'PARSE')) {
    for (const edge of cyclicEdges(buildGraph(root).graph)) {
      issues.push({ file: edge.split(' → ')[0], line: 1, type: 'CIRCULAR_DEP', message: edge });
    }
  }
  return issues;
}

if (require.main === module) {
  const issues = auditTree();
  for (const { type, file, line, message } of issues) console.log(`[${type}] ${file}:${line} — ${message}`);
  console.log(`Code quality audit found ${issues.length} issue(s).`);
  process.exitCode = issues.length ? 1 : 0;
}
module.exports = { auditSource, auditTree };
