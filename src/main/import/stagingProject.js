'use strict';

const { ImportSagaService } = require('./importSaga');
const staging = require('./stagingStorage');

const cancelImport = id => new ImportSagaService().cancel(id);

async function discardStagingProject(id) {
  const run = await cancelImport(id);
  if (!['cancelled', 'completed'].includes(run.state)) {
    throw Object.assign(new Error('请先恢复未完成的提交'), { code: 'recovery_required' });
  }
  return staging.markDiscarded(id);
}

async function cancelPromotion(id) {
  const run = await cancelImport(id);
  return { committed: run.state === 'completed', result: run.result };
}

module.exports = {
  createStagingProject: staging.createStagingProject,
  getStagingProject: staging.getStagingProject,
  listStagingProjects: staging.listStagingProjects,
  checkDuplicateImport: staging.checkDuplicateImport,
  findDuplicateSource: staging.findDuplicateSource,
  getPromotion: staging.getPromotion,
  discardStagingProject,
  cleanupExpiredProjects: () => staging.cleanupExpiredProjects(cancelImport),
  promoteToNovel: async (id, options = {}) => new ImportSagaService().promoteImport(id, options),
  cancelPromotion,
  requestPromotionCancel: async id => cancelImport(id),
};
