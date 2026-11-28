'use strict';

const path = require('node:path');
const { paths } = require('../store/paths');
const { ImportSagaService } = require('./importSaga');
const records = require('./reviewRecords');

// Staging decisions also advance the owning import run's revision.
function route(root, id, action, input) {
  const staging = path.join(paths().root, 'import-staging');
  if (path.resolve(path.dirname(root)) === path.resolve(staging)) {
    return new ImportSagaService().reviewImport(path.basename(root), id, action, input);
  }
  return records[action](root, id, input);
}

module.exports = {
  create: records.create,
  get: records.get,
  list: records.list,
  fieldsForChanges: records.fieldsForChanges,
  fieldLabel: records.fieldLabel,
  decide: (root, id, input) => route(root, id, 'decide', input),
  finish: (root, id, input) => route(root, id, 'finish', input),
};
