'use strict';

// One global browser source has one explicit destination. The source snapshot
// survives failures; project bytes and its receipt commit in one transaction.
const path = require('node:path');
const { createHash } = require('node:crypto');
const { paths } = require('./paths');
const { readJson, writeJson } = require('./jsonStore');
const storage = require('./projectTransactions');
const novels = require('./novels');
const data = require('./novelData');

function sourcePlan(source) {
  if (!source || typeof source.chaptersRaw !== 'string' || typeof source.styleRaw !== 'string') throw new Error('旧缓存来源格式无效');
  const parsed = source.chaptersRaw ? JSON.parse(source.chaptersRaw) : null;
  const tree = Array.isArray(parsed) ? { volumes: [{ sections: [{ chapters: parsed }] }] } : parsed;
  if (tree && !Array.isArray(tree.volumes)) throw new Error('旧章节结构无效，原缓存已保留');
  const chapters = [];
  for (const volume of tree?.volumes || []) {
    if (!Array.isArray(volume.sections)) throw new Error('旧卷结构无效');
    for (const section of volume.sections) {
      if (!Array.isArray(section.chapters)) throw new Error('旧节结构无效');
      for (const chapter of section.chapters) {
        if (!chapter || typeof chapter.content !== 'string') throw new Error('旧章节正文格式无效');
        chapters.push({ name: `chapter-${String(chapters.length + 1).padStart(3, '0')}.md`, content: chapter.content });
      }
    }
  }
  if (!chapters.length && !source.styleRaw) throw new Error('没有可迁移的旧缓存');
  return { chapters, style: source.styleRaw };
}
async function importLegacy({ novelId, source, confirmed, resume = false }) {
  if (confirmed !== true || !novelId) throw new Error('请选择旧缓存所属作品并确认导入');
  const root = paths().root;
  const claimFile = path.join(root, 'legacy-browser-source.json');
  return storage.exclusive(root, async () => {
    const missing = Symbol('missing legacy import record');
    const stored = await readJson(claimFile, missing);
    let claim = stored === missing ? null : stored;
    if (stored !== missing && (!claim || !['selected', 'completed'].includes(claim.state) || !claim.novelId || !claim.targetDir || !claim.source
      || createHash('sha256').update(JSON.stringify(claim.source)).digest('hex') !== claim.digest)) throw new Error('旧缓存迁移记录损坏，已停止以保留现场');
    if (resume) {
      if (!claim || claim.novelId !== novelId) throw new Error('此作品没有已选定的旧缓存迁移');
      source = claim.source;
    }
    const plan = sourcePlan(source);
    const digest = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    if (claim && (claim.novelId !== novelId || claim.digest !== digest)) throw new Error('此旧缓存已绑定其他作品或来源已改变；请先核对原迁移记录');
    const np = await novels.pathsFor(novelId);
    if (claim && claim.targetDir !== storage.canonicalRoot(np.root)) throw new Error('迁移目标目录已变化，需要核对原记录');
    if (!claim) {
      // Read failures propagate before claiming or writing anything.
      if ((await data.listChapters(np.root)).length || await data.readStyleMemory(np.root)) throw new Error('目标作品已有内容，请选择专用空项目导入，再使用审阅合并');
      claim = { schemaVersion: 1, novelId, targetDir: storage.canonicalRoot(np.root), digest, source, state: 'selected', selectedAt: new Date().toISOString() };
      await writeJson(claimFile, claim);
    }
    const receipt = await storage.transaction(np.root, async () => {
      const receiptFile = path.join(np.root, '.mana', 'legacy-import.json');
      const prior = await readJson(receiptFile, missing);
      if (prior !== missing) {
        if (!prior || typeof prior !== 'object') throw new Error('迁移回执损坏，已停止以保留现场');
        if (prior.digest !== digest || prior.novelId !== novelId) throw new Error('迁移回执身份不匹配');
        return prior;
      }
      if ((await data.listChapters(np.root)).length || await data.readStyleMemory(np.root)) throw new Error('目标版本已改变，迁移停止；原缓存与选择记录已保留');
      for (const chapter of plan.chapters) {
        await data.writeChapter(np.root, chapter.name, chapter.content);
        if (await data.readChapterRaw(np.root, chapter.name) !== chapter.content) throw new Error('旧章节读回不一致');
      }
      if (plan.style) {
        await data.writeStyleMemory(np.root, plan.style);
        if (await data.readStyleMemory(np.root) !== plan.style) throw new Error('旧文风读回不一致');
      }
      const result = { novelId, digest, migratedChapters: plan.chapters.length, migratedStyleMemoryChars: plan.style.length, completedAt: new Date().toISOString() };
      await writeJson(receiptFile, result);
      return result;
    });
    await writeJson(claimFile, { ...claim, state: 'completed', receipt });
    return receipt;
  });
}
module.exports = { importLegacy, sourcePlan };
