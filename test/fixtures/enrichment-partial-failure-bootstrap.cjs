'use strict';
const path = require('node:path');
const repo = path.resolve(__dirname, '../..');
const target = require.resolve(path.join(repo, 'test/structure-search-ui-e2e.js'));
require.cache[target] = { id: target, filename: target, loaded: true, exports: require('../enrichment-partial-failure-ui.cjs') };
require(path.join(repo, 'main.js'));
