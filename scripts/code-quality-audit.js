'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');
const { entries, productionFiles } = require('./production-files');

const arrayCallbacks = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort', 'toSorted']);
const hooks = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect']);

function binding(source, identifier) {
  for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
}

function isCommonJsImport(source, def) {
  if (source.ast.sourceType !== 'commonjs' || def.type !== 'Variable' || def.parent.kind !== 'const') return false;
  const { id, init } = def.node;
  // Destructuring with rest can intentionally exclude an otherwise unread key.
  if (id.type !== 'Identifier' && !(id.type === 'ObjectPattern'
    && id.properties.every(property => property.type === 'Property' && property.value.type === 'Identifier'))) return false;
  let call = init;
  while (call?.type === 'MemberExpression' && !call.computed) call = call.object;
  return call?.type === 'CallExpression' && call.callee.type === 'Identifier' && call.callee.name === 'require'
    && call.arguments.length === 1 && typeof call.arguments[0].value === 'string'
    && !binding(source, call.callee)?.defs.length;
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
            if ((def.type === 'ImportBinding' || isCommonJsImport(source, def))
              && !variable.references.some(reference => reference.isRead()) && !jsxBindings.has(variable)) {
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
function auditSource(content, { allowTopLevelReturn = false } = {}) {
  return linter.verify(content, {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: allowTopLevelReturn ? 'commonjs' : 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { mana: { rules: { bindings: bindingRule } } },
    rules: { 'mana/bindings': 'error' },
  }, { allowInlineConfig: false }).map(message => ({ line: message.line, type: message.messageId || 'PARSE', message: message.message }));
}

function auditTree(root = path.resolve(__dirname, '..')) {
  const issues = [];
  for (const file of productionFiles(root)) {
    if (file.endsWith('.json')) continue;
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    const outputFile = file.startsWith('src/') ? file.slice(4) : file;
    const allowTopLevelReturn = entries.includes(file) || file.endsWith('.cjs')
      || (file.startsWith('src/main/') && file.endsWith('.js'));
    for (const issue of auditSource(content, { allowTopLevelReturn })) {
      issues.push({ file: outputFile, ...issue });
    }
  }
  return issues;
}

module.exports = { auditSource, auditTree };
