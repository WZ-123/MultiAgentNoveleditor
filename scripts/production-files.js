'use strict';

const fastGlob = require('fast-glob');

const entries = ['main.js', 'preload.js', 'mcp-server-entry.js'];

function productionFiles(root) {
  return [...entries, ...fastGlob.sync('{src,relay-worker/src}/**/*.{js,jsx,mjs,cjs,json}', { cwd: root })].sort();
}

module.exports = { entries, productionFiles };
