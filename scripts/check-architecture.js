'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire, isBuiltin } = require('node:module');
const { parse, VisitorKeys } = require('espree');
const { entries, productionFiles } = require('./production-files');

const projectRoot = path.resolve(__dirname, '..');
const sourceExtensions = ['.js', '.jsx', '.mjs', '.cjs'];
const viteExtensions = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];

function visitSource(source, file, inspect, withScope = false) {
  let ast;
  try {
    ast = parse(source, {
      ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true, globalReturn: true },
      range: withScope, loc: withScope, tokens: withScope, comment: withScope,
    });
  } catch (error) {
    throw new Error(file + ':' + error.lineNumber + ' ' + error.message, { cause: error });
  }
  function visit(node, parent) {
    if (!node) return;
    inspect(node, parent, ast);
    for (const key of VisitorKeys[node.type] || []) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(item => visit(item, node));
      else visit(child, node);
    }
  }
  visit(ast);
}

// Reuse Espree's tree, including its support for top-level returns in host files.
// Scope analysis is only needed for possible CommonJS calls.
function globalIdentifiers(source, ast) {
  const { Linter, SourceCode } = require('eslint');
  const linter = new Linter();
  linter.verify(new SourceCode(source, ast), {}, { allowInlineConfig: false });
  return new Set(linter.getSourceCode().scopeManager.globalScope.through.map(ref => ref.identifier));
}

function staticString(node) {
  return node?.type === 'TemplateLiteral' && !node.expressions.length
    ? node.quasis[0].value.cooked : node?.value;
}

function readImports(source, file) {
  let globals;
  const imports = [];
  visitSource(source, file, (node, parent, ast) => {
    let specifier;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) {
      specifier = node.source;
    } else if (node.type === 'CallExpression') {
      const { callee } = node;
      const direct = callee.type === 'Identifier' && callee.name === 'require';
      const member = callee.type === 'MemberExpression' && callee.object.name === 'module'
        && (callee.computed ? staticString(callee.property) : callee.property.name) === 'require';
      if (!direct && !member) return;
      globals ??= globalIdentifiers(source, ast);
      if (!globals.has(direct ? callee : callee.object)) return;
      [specifier] = node.arguments;
    }
    const name = staticString(specifier);
    if (typeof name === 'string') imports.push({ name, commonjs: node.type === 'CallExpression' });
  }, true);
  return imports;
}

function layer(file) {
  if (file.startsWith('src/domain/')) return 'domain';
  if (file.startsWith('src/main/') || entries.includes(file)) return 'host';
  if (file.startsWith('relay-worker/')) return 'relay';
  return 'renderer';
}

function resolveLocal(file, name, commonjs, root) {
  const full = path.resolve(root, file);
  // Shared domain modules must also load in Node. Vite resolution is renderer-only.
  if (layer(file) === 'renderer' && !commonjs) {
    const local = name.startsWith('@/') ? '/src/' + name.slice(2) : name;
    const base = local.startsWith('/') ? path.join(root, local) : path.resolve(path.dirname(full), local);
    return [base, ...viteExtensions.map(ext => base + ext), ...viteExtensions.map(ext => path.join(base, 'index' + ext))]
      .find(candidate => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
  }
  if (name.startsWith('@/')) return;
  if (commonjs) {
    try { return createRequire(full).resolve(name); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
    return;
  }
  const target = path.resolve(path.dirname(full), name);
  if (fs.statSync(target, { throwIfNoEntry: false })?.isFile()) return target;
}

// This inventory suggests review candidates. Equal syntax can serve different contracts.
function duplicateFunctions(directory = projectRoot) {
  const groups = new Map();
  for (const file of productionFiles(directory)) {
    if (file.endsWith('.json')) continue;
    const code = fs.readFileSync(path.join(directory, file), 'utf8');
    visitSource(code, file, (node, parent) => {
      if (!['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)
          || (node.type !== 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement')) return;
      const name = node.id?.name || (parent?.type === 'VariableDeclarator' ? parent.id?.name : parent?.key?.name);
      if (!name) return;
      const key = JSON.stringify([node.type === 'ArrowFunctionExpression', node.async, Boolean(node.generator), node.params, node.body], (field, value) => {
        if (['start', 'end', 'raw'].includes(field)) return undefined;
        return typeof value === 'bigint' ? value.toString() : value;
      });
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ file, name });
    });
  }
  return [...groups.values()].filter(group => new Set(group.map(item => item.file)).size > 1);
}

function buildGraph(directory = projectRoot) {
  const root = fs.realpathSync(directory);
  const graph = new Map(productionFiles(root).map(file => [file, new Set()]));
  const violations = [];
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const runtimeDependencies = new Set(Object.keys(manifest.dependencies || {}));
  const rendererRuntimeImports = new Map();
  const sharedRuntimeImports = new Set();
  for (const [file, deps] of graph) {
    const owner = layer(file);
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (file.endsWith('.json')) {
      try { JSON.parse(source); }
      catch (error) { throw new Error(file + ': ' + error.message, { cause: error }); }
      continue;
    }
    for (const { name, commonjs } of readImports(source, file)) {
      const vite = owner === 'renderer' && !commonjs;
      const reference = commonjs ? name : name.split(/[?#]/u, 1)[0];
      const fromRoot = vite && name.startsWith('/') && (reference.startsWith('/src/')
        || reference.startsWith('/relay-worker/') || entries.includes(reference.slice(1)));
      if (!name.startsWith('.') && !name.startsWith('@/') && !fromRoot) {
        const parts = name.split('/');
        const packageName = name.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
        const hostOnly = isBuiltin(name) || name === 'electron' || name.startsWith('electron/');
        const uiFramework = /^(?:react|react-dom|react-native|@heroui\/react)(?:\/|$)/u.test(name);
        if (runtimeDependencies.has(packageName)) {
          if (owner === 'renderer' && !rendererRuntimeImports.has(packageName)) {
            rendererRuntimeImports.set(packageName, file + ' → ' + name);
          } else if (['domain', 'host'].includes(owner)) {
            sharedRuntimeImports.add(packageName);
          }
        }
        if ((['domain', 'renderer'].includes(owner) && hostOnly) || (owner === 'domain' && uiFramework)) {
          violations.push(file + ' → ' + name);
        } else if (['domain', 'host'].includes(owner) && !(owner === 'host' && hostOnly)) {
          if (!runtimeDependencies.has(packageName)) violations.push(file + ' → ' + name);
        }
        continue;
      }
      const resolved = resolveLocal(file, reference, commonjs, root);
      if (!resolved) {
        violations.push(file + ' → missing ' + name);
        continue;
      }
      const dep = path.relative(root, resolved).split(path.sep).join('/');
      if (!graph.has(dep)) {
        // The desktop entry also dispatches development-only UI test commands.
        if (sourceExtensions.includes(path.extname(dep)) && !(file === 'main.js' && dep.startsWith('test/'))) {
          violations.push(file + ' → outside production: ' + dep);
        }
        continue;
      }
      // Vite embeds the text or a URL. Check the layer without inventing a runtime cycle.
      const query = name.slice(reference.length).split('#', 1)[0];
      const asset = vite && /[?&](?:raw|url)(?:&|$)/u.test(query);
      if (!asset) deps.add(dep);
      const storeImportsService = file.startsWith('src/main/store/')
        && /^src\/main\/(?:ipc|lan|mcp|codex-runtime|sync|import)\//u.test(dep);
      if (storeImportsService || (owner !== layer(dep) && !(layer(dep) === 'domain' && ['renderer', 'host'].includes(owner)))) {
        violations.push(file + ' → ' + dep);
      }
    }
  }
  for (const [packageName, reference] of rendererRuntimeImports) {
    if (!sharedRuntimeImports.has(packageName)) {
      violations.push(reference + ' (renderer-only production dependency)');
    }
  }
  return { graph, violations };
}

// An edge is cyclic exactly when its target can already reach its source.
function cyclicEdges(graph) {
  const result = [];
  for (const [file, deps] of graph) {
    const seen = new Set();
    const pending = [...deps];
    while (pending.length) {
      const next = pending.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      for (const dep of graph.get(next)) pending.push(dep);
    }
    for (const source of seen) {
      if (graph.get(source).has(file)) result.push(source + ' → ' + file);
    }
  }
  return result.sort();
}

function checkArchitecture(directory = projectRoot) {
  const { graph, violations } = buildGraph(directory);
  const cycles = cyclicEdges(graph);
  const { auditTree } = require('./code-quality-audit');
  const qualityIssues = auditTree(directory);
  return {
    files: graph.size,
    edges: [...graph.values()].reduce((n, deps) => n + deps.size, 0),
    cycles,
    errors: [
      ...violations,
      ...cycles.map(edge => 'Cyclic dependency: ' + edge),
      ...qualityIssues.map(issue => `[${issue.type}] ${issue.file}:${issue.line} — ${issue.message}`),
    ],
  };
}

if (require.main === module) {
  if (process.argv.includes('--duplicates')) {
    console.log(JSON.stringify(duplicateFunctions(), null, 2));
  } else if (process.argv.includes('--dot')) {
    const { graph } = buildGraph();
    console.log('digraph dependencies {');
    for (const [file, deps] of graph) {
      console.log('  ' + JSON.stringify(file) + ';');
      for (const dep of deps) console.log('  ' + JSON.stringify(file) + ' -> ' + JSON.stringify(dep) + ';');
    }
    console.log('}');
  } else {
    const { files, edges, cycles, errors } = checkArchitecture();
    console.log('Architecture: ' + files + ' modules, ' + edges + ' local imports, ' + cycles.length + ' cyclic edges.');
    for (const error of errors) console.error(error);
    process.exitCode = errors.length ? 1 : 0;
  }
}

module.exports = { buildGraph, checkArchitecture, cyclicEdges, duplicateFunctions, entries, productionFiles, readImports };
