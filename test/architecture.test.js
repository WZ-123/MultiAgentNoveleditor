'use strict';
const assert = require('node:assert/strict');
const { buildGraph, checkArchitecture, cyclicEdges, duplicateFunctions, readImports } = require('../scripts/check-architecture');
const { cloneJson, strictCloneJson } = require('../src/domain/json.mjs');

const imports = readImports(`
  // require('./ignored')
  import { x } from './a.mjs';
  export { x as y } from '@/domain/shared';
  function optional() { return require('./b.cjs'); }
  const load = () => import('./c.jsx');
  function local(module) { module.require('./not-a-dependency'); }
  loader.require('./other-object');
  module[method]('./dynamic');
  const sample = "import('./not-code')";
`, 'fixture');
assert.deepEqual(imports.map(item => item.name).sort(), ['./a.mjs', './b.cjs', './c.jsx', '@/domain/shared']);
assert.deepEqual(readImports(`
  module[\`require\`](\`./host\`);
  function injected(require) { require('fs'); }
  function local(module) { module[\`require\`]('./fake'); }
  { const require = loader; require('./shadowed'); }
  module[\`require\${suffix}\`]('./dynamic');
  return require('./real');
`, '/main.js'), [
  { name: './host', commonjs: true },
  { name: './real', commonjs: true },
]);
assert.throws(() => readImports('\nconst =', 'invalid.js'), /invalid\.js:2 /);
assert.deepEqual(cyclicEdges(new Map([
  ['a', ['b']], ['b', ['c']], ['c', ['a', 'c', 'leaf']], ['leaf', []],
].map(([name, deps]) => [name, new Set(deps)]))), ['a → b', 'b → c', 'c → a', 'c → c']);

assert.throws(() => strictCloneJson(undefined));
assert.equal(cloneJson(undefined), undefined);
assert.equal(cloneJson(null), null);
const jsonInput = { rows: [{ at: new Date(0), score: NaN }] };
const jsonOutput = strictCloneJson(jsonInput);
assert.deepEqual(jsonOutput, { rows: [{ at: '1970-01-01T00:00:00.000Z', score: null }] });
jsonOutput.rows[0].score = 1;
jsonOutput.rows.push(null);
assert.equal(jsonInput.rows.length, 1);
assert.ok(Number.isNaN(jsonInput.rows[0].score));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const qualityImports = readImports(
  fs.readFileSync(path.join(__dirname, '../scripts/code-quality-audit.js'), 'utf8'),
  'scripts/code-quality-audit.js',
);
assert.equal(
  qualityImports.some(({ name }) => name === './check-architecture'),
  false,
  'quality scanner must not depend on the architecture composer',
);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-module-boundaries-'));
try {
  const sources = {
    'package.json': JSON.stringify({
      dependencies: {
        '@scope/declared': '1.0.0',
        '@scope/renderer-only': '1.0.0',
        'declared-package': '1.0.0',
        'shared-package': '1.0.0',
      },
      devDependencies: {
        json5: '2.2.3',
        'renderer-dev-only': '1.0.0',
      },
    }),
    'main.js': "require('./src/main/host')",
    'preload.js': '',
    'src/main/first.js': 'const first = function (x) { return x + 1n; };',
    'src/main/second.js': 'function second(x) { /* same */ return x + 1n; }',
    'src/main/third.js': 'async function third(x) { return x + 1n; }',
    'src/main/arrow.js': 'const arrow = x => { return x + 1n; };',
    'src/main/persisted-first.js': 'const fingerprint = x => x + 1n;',
    'src/main/persisted-second.js': 'const fingerprint = x => x + 1n; const variant = x => x + 2n;',
    'mcp-server-entry.js': '',
    'src/main/host.js': "require('@/domain/core.mjs'); require('../domain/core'); require('../domain/core.mjs'); require('json5/lib/parse'); require('declared-package/subpath'); require('@scope/declared/subpath'); require('shared-package'); require('node:fs'); require('electron'); require('electron/main')",
    'src/domain/core.mjs': "import 'react/jsx-runtime'; import 'undeclared-package/subpath'; import 'declared-package'; import '../main/host.js'",
    'src/app.jsx': "import '@/domain/core'; import '@scope/renderer-only/subpath'; import 'shared-package/subpath'; import 'renderer-dev-only/subpath'; import 'node:fs'; import './main/host'; import './choice'; import './main/policy.json'; import '@/domain/schema'",
    'src/main/policy.json': '{}',
    'src/domain/schema.json': '[]',
    'src/assets.jsx': "import './choice.js?raw'; import '@/domain/schema.json?url'; import '/src/main/host.js?raw'; import './absent.txt?url'; import './choice.mjs?v=2'; import '/preload.js#entry'",
    'src/main/store/records.js': [
      "require('../../domain/core.mjs'); require('../events/clientEvents'); require('../jsonDigest');",
      "require('../ipc/entry'); require('../lan/entry'); require('../mcp/entry');",
      "require('../codex-runtime/entry'); require('../sync/entry'); import('../import/entry.js');",
    ].join('\n'),
    'src/main/events/clientEvents.js': '',
    'src/main/jsonDigest.js': '',
    'src/main/ipc/entry.js': '',
    'src/main/lan/entry.js': '',
    'src/main/mcp/entry.js': '',
    'src/main/codex-runtime/entry.js': '',
    'src/main/sync/entry.js': '',
    'src/main/import/entry.js': '',
    'src/main/load.js': "module.require('./host'); module['require']('undeclared'); module.require('./host.js?raw')",
    'src/choice.mjs': '',
    'src/choice.js': '',
    'relay-worker/src/index.js': "import '../../src/domain/core.mjs'",
  };
  for (const [file, content] of Object.entries(sources)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  assert.deepEqual(duplicateFunctions(root), [
    [
      { file: 'src/main/first.js', name: 'first' }, { file: 'src/main/second.js', name: 'second' },
    ],
    [
      { file: 'src/main/persisted-first.js', name: 'fingerprint' },
      { file: 'src/main/persisted-second.js', name: 'fingerprint' },
    ],
  ]);
  const { graph, violations } = buildGraph(root);
  assert.ok(graph.get('src/app.jsx').has('src/domain/core.mjs'));
  assert.ok(graph.get('src/app.jsx').has('src/domain/schema.json'));
  assert.ok(graph.get('src/app.jsx').has('src/choice.mjs'));
  assert.ok(graph.get('src/main/host.js').has('src/domain/core.mjs'));
  assert.deepEqual(graph.get('src/assets.jsx'), new Set(['src/choice.mjs', 'preload.js']));
  assert.deepEqual(graph.get('src/main/load.js'), new Set(['src/main/host.js']));
  const storeDeps = graph.get('src/main/store/records.js');
  for (const dep of ['src/domain/core.mjs', 'src/main/events/clientEvents.js', 'src/main/jsonDigest.js']) {
    assert.ok(storeDeps.has(dep), dep);
  }
  assert.deepEqual(violations.sort(), [
    'relay-worker/src/index.js → src/domain/core.mjs',
    'src/app.jsx → @scope/renderer-only/subpath (renderer-only production dependency)',
    'src/app.jsx → node:fs',
    'src/app.jsx → src/main/host.js',
    'src/app.jsx → src/main/policy.json',
    'src/assets.jsx → missing ./absent.txt?url',
    'src/assets.jsx → preload.js',
    'src/assets.jsx → src/main/host.js',
    'src/domain/core.mjs → react/jsx-runtime',
    'src/domain/core.mjs → src/main/host.js',
    'src/domain/core.mjs → undeclared-package/subpath',
    'src/main/host.js → json5/lib/parse',
    'src/main/host.js → missing ../domain/core',
    'src/main/host.js → missing @/domain/core.mjs',
    'src/main/load.js → missing ./host.js?raw',
    'src/main/load.js → undeclared',
    ...['codex-runtime', 'import', 'ipc', 'lan', 'mcp', 'sync'].map(service =>
      'src/main/store/records.js → src/main/' + service + '/entry.js'),
  ]);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const qualityRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-architecture-quality-'));
try {
  const sources = {
    'package.json': JSON.stringify({ dependencies: {} }),
    'main.js': '',
    'preload.js': '',
    'mcp-server-entry.js': '',
    'src/domain/helper.js': 'export const helper = value => value;',
    'src/domain/unused.js': "import { helper } from './helper.js';\nexport const value = 1;",
  };
  for (const [file, content] of Object.entries(sources)) {
    const target = path.join(qualityRoot, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  assert.deepEqual(checkArchitecture(qualityRoot), {
    files: 5,
    edges: 1,
    cycles: [],
    errors: ['[UNUSED_IMPORT] domain/unused.js:1 — imported "helper" is never used'],
  });
} finally {
  fs.rmSync(qualityRoot, { recursive: true, force: true });
}
assert.ok(
  require.cache[path.join(__dirname, 'code-quality-audit.js')] === undefined,
  'architecture composition must not load the test CLI',
);

const { files, edges, cycles, errors } = checkArchitecture();
assert.equal(errors.length === 0, true, errors.join('\n'));
console.log(`Architecture verified across ${files} modules and ${edges} local imports. Cyclic edges: ${cycles.length}.`);
