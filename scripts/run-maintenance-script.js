'use strict';
const { runCatalog } = require('./run-script-catalog');
process.exitCode = runCatalog(require('../maintenance-scripts.json').scripts, 'node scripts/run-maintenance-script.js');
