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

function requiredModule(source, call) {
  if (call?.type === 'CallExpression' && call.callee.type === 'Identifier' && call.callee.name === 'require'
    && call.arguments.length === 1 && typeof call.arguments[0].value === 'string'
    && !binding(source, call.callee)?.defs.length) return call.arguments[0].value;
}

function isCommonJsImport(source, def) {
  if (source.ast.sourceType !== 'commonjs' || def.type !== 'Variable' || def.parent.kind !== 'const') return false;
  const { id, init } = def.node;
  // Destructuring with rest can intentionally exclude an otherwise unread key.
  if (id.type !== 'Identifier' && !(id.type === 'ObjectPattern'
    && id.properties.every(property => property.type === 'Property' && property.value.type === 'Identifier'))) return false;
  let call = init;
  while (call?.type === 'MemberExpression' && !call.computed) call = call.object;
  return requiredModule(source, call) !== undefined;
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

// Match the sender's actual binding. Merely looking up one window or counting
// renderers is not a broadcast.
function broadcastCollection(source, sender) {
  if (sender.type !== 'Identifier') return;
  const def = binding(source, sender)?.defs[0];
  if (def?.type === 'Variable' && def.node.id === def.name && def.parent.parent.type === 'ForOfStatement') {
    return def.parent.parent.right;
  }
  if (def?.type !== 'Parameter' || def.node.params[0] !== def.name) return;
  const call = def.node.parent;
  if (call.type === 'CallExpression' && call.arguments[0] === def.node && call.callee.type === 'MemberExpression'
      && !call.callee.computed && ['forEach', 'map'].includes(call.callee.property.name)) return call.callee.object;
}

// Follow immutable aliases back to Electron. Ignore mutable or unknown sources.
function electronApi(source, node, seen = new Set()) {
  if (!node || seen.has(node)) return;
  seen.add(node);
  if (node.type === 'ChainExpression') return electronApi(source, node.expression, seen);
  if (node.type === 'LogicalExpression' && ['||', '??'].includes(node.operator)
      && node.right.type === 'ArrayExpression' && !node.right.elements.length) return electronApi(source, node.left, seen);
  if (node.type === 'MemberExpression' && !node.computed) {
    const owner = electronApi(source, node.object, seen);
    return owner && owner + '.' + node.property.name;
  }
  const electron = ['electron', 'electron/main'];
  if (node.type === 'CallExpression') {
    if (electron.includes(requiredModule(source, node))) return 'electron';
    if (electronApi(source, node.callee, seen) === 'electron.webContents.getAllWebContents') return 'windows';
  }
  if (node.type !== 'Identifier') return;
  const def = binding(source, node)?.defs[0];
  if (def?.type === 'ImportBinding' && electron.includes(def.parent.source.value)) {
    return def.node.type === 'ImportSpecifier' ? 'electron.' + def.node.imported.name : 'electron';
  }
  if (def?.type !== 'Variable' || def.parent.kind !== 'const') return;
  const init = electronApi(source, def.node.init, seen);
  if (!init || def.node.id === def.name) return init;
  const prop = def.name.parent;
  if (prop.type === 'Property' && !prop.computed && prop.parent === def.node.id) return init + '.' + prop.key.name;
}

const broadcastRule = {
  meta: { messages: { DIRECT_BROADCAST: 'Send public events through src/main/events/clientEvents.js' } },
  create(context) {
    const source = context.sourceCode;
    return {
      'CallExpression[callee.type="MemberExpression"][callee.computed=false][callee.property.name="send"]'(node) {
        const collection = broadcastCollection(source, node.callee.object);
        if (electronApi(source, collection) === 'windows') context.report({ node, messageId: 'DIRECT_BROADCAST' });
      },
    };
  },
};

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
function auditSource(content, { allowTopLevelReturn = false, file = '' } = {}) {
  const eventProducer = /^src\/main\/(?:ipc|store|events)\//u.test(file) && file !== 'src/main/events/clientEvents.js';
  return linter.verify(content, {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: allowTopLevelReturn ? 'commonjs' : 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { mana: { rules: { bindings: bindingRule, broadcast: broadcastRule } } },
    rules: { 'mana/bindings': 'error', 'mana/broadcast': eventProducer ? 'error' : 'off' },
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
    for (const issue of auditSource(content, { allowTopLevelReturn, file })) {
      issues.push({ file: outputFile, ...issue });
    }
  }
  return issues;
}

module.exports = { auditSource, auditTree };
