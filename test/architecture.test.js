'use strict';
const assert = require('node:assert/strict');
const { buildGraph, checkArchitecture, cyclicEdges, readImports } = require('../scripts/check-architecture');

const imports = readImports(`
  // require('./ignored')
  import { x } from './a.mjs';
  export { x as y } from '@/domain/shared';
  function optional() { return require('./b.cjs'); }
  const load = () => import('./c.jsx');
  const sample = "import('./not-code')";
`, 'fixture');
assert.deepEqual(imports.map(item => item.name).sort(), ['./a.mjs', './b.cjs', './c.jsx', '@/domain/shared']);
assert.deepEqual(cyclicEdges(new Map([
  ['a', ['b']], ['b', ['c']], ['c', ['a', 'c', 'leaf']], ['leaf', []],
].map(([name, deps]) => [name, new Set(deps)]))), ['a → b', 'b → c', 'c → a', 'c → c']);

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-module-boundaries-'));
try {
  const sources = {
    'main.js': "require('./src/main/host')",
    'preload.js': '',
    'mcp-server-entry.js': '',
    'src/main/host.js': "require('@/domain/core.mjs'); require('../domain/core'); require('../domain/core.mjs')",
    'src/domain/core.mjs': "import 'react/jsx-runtime'; import '../main/host.js'",
    'src/app.jsx': "import '@/domain/core'; import 'node:fs'; import './main/host'",
    'relay-worker/src/index.js': "import '../../src/domain/core.mjs'",
  };
  for (const [file, content] of Object.entries(sources)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const { graph, violations } = buildGraph(root);
  assert.ok(graph.get('src/app.jsx').has('src/domain/core.mjs'));
  assert.ok(graph.get('src/main/host.js').has('src/domain/core.mjs'));
  assert.deepEqual(violations.sort(), [
    'relay-worker/src/index.js → src/domain/core.mjs',
    'src/app.jsx → node:fs',
    'src/app.jsx → src/main/host.js',
    'src/domain/core.mjs → react/jsx-runtime',
    'src/domain/core.mjs → src/main/host.js',
    'src/main/host.js → missing ../domain/core',
    'src/main/host.js → missing @/domain/core.mjs',
  ]);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const { files, edges, cycles, errors } = checkArchitecture();
assert.deepEqual(errors, [], errors.join('\n'));
console.log(`Architecture verified across ${files} modules and ${edges} local imports. Existing cyclic edges: ${cycles.length}.`);
