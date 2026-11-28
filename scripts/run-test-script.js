'use strict';
const { runCatalog } = require('./run-script-catalog');
process.exitCode = runCatalog(require('../test-scripts.json').scripts, 'npm test --');
