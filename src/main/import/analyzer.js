'use strict';

const path = require('node:path');
const { ImportSagaService } = require('./importSaga');
const jobs = require('./analysisJobs');

module.exports = {
  extractCharacters: jobs.extractCharacters,
  startAnalyses: dir => new ImportSagaService().analyzeImport(path.basename(dir)),
  finalizeAnalyses: dir => new ImportSagaService().finishAnalysisImport(path.basename(dir)),
};
