'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runCatalog(scripts, usage, [name, ...rawArgs] = process.argv.slice(2)) {
  if (!Object.hasOwn(scripts, name)) {
    console.error(`用法: ${usage} <脚本名> [-- 参数]`);
    console.error('可用脚本:');
    for (const key of Object.keys(scripts)) console.error(`  ${key}`);
    return 1;
  }

  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const result = spawnSync([scripts[name], ...args.map(quote)].join(' '), {
    cwd: path.join(__dirname, '..'),
    shell: true,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

module.exports = { runCatalog };
