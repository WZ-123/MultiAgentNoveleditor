'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

function run(command, args, shell = false) {
  const result = spawnSync(command, args, {
    cwd: path.join(__dirname, '..'),
    shell,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function runCatalog(scripts, usage, [name, ...rawArgs] = process.argv.slice(2)) {
  if (!Object.hasOwn(scripts, name)) {
    console.error(`用法: ${usage} <脚本名> [-- 参数]`);
    console.error('可用脚本:');
    for (const key of Object.keys(scripts)) console.error(`  ${key}`);
    return 1;
  }

  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const command = scripts[name];
  const steps = command.split(' && ');
  const last = steps.at(-1);
  // Both catalogs use bare Node commands, optionally after build/test steps.
  // Keep trusted shell syntax on the shell path for any other command shape.
  if (last.startsWith('node ') && steps.every(step => /^(?:node|npx vite build)(?: [\w./:=+-]+)*$/.test(step))) {
    const previous = steps.slice(0, -1);
    if (previous.length) {
      const status = run(previous.join(' && '), [], true);
      if (status !== 0) return status;
    }
    return run(process.execPath, [...last.slice('node '.length).split(' '), ...args]);
  }

  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  return run([command, ...args.map(quote)].join(' '), [], true);
}

module.exports = { runCatalog };
