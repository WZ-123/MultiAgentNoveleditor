'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { novelPaths } = require('../store/paths');
const novels = require('../store/novels');
const storage = require('../store/projectTransactions');
const { chapterPath, contentHashExact } = require('../store/resourceIdentity');
const {
  assertContainedFile, readProjectText, readOptionalProjectText, isLegacyMemoryName, legacyFileIsCard,
} = require('../store/entityIdentity');

async function captureDirectory(root, domain, resources) {
  const directory = path.join(root, domain);
  if (!await assertContainedFile(root, directory)) return;
  const files = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of files.sort((a, b) => a.name.localeCompare(b.name))) {
    const { name } = entry;
    // Skip private memories without opening them. A mixed-case legacy suffix
    // may also identify a card, so classify it using the text we already read.
    if (name.endsWith('.memory.json') || (domain === 'characters' && name.toLowerCase() === '.memories')) continue;
    const relative = `${domain}/${name}`;
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      await captureDirectory(root, relative, resources);
    } else if (['.md', '.json', '.jsonl'].includes(path.extname(name))) {
      const text = await readProjectText(root, path.join(directory, name));
      if (domain === 'characters' && isLegacyMemoryName(name) && !legacyFileIsCard(name, JSON.parse(text))) continue;
      resources[relative] = text;
    }
  }
}

// Capture once under the project boundary. Analysis reads this immutable source;
// the ordinary import review and merge continue to own all formal writes.
async function scanExistingChapters(novelId, options = {}, service) {
  const captured = await novels.withRegisteredNovel(novelId, async entry => {
    const np = novelPaths(storage.canonicalRoot(entry.dir));
    return storage.transaction(np.root, async () => {
      // The registry check precedes the project lock. Bind metadata to the same
      // project version as the chapter bytes and author hints.
      const meta = await novels.readNovelMetadata(np.root, { expectedId: novelId });
      const requested = options.chapterNames;
      if (requested !== undefined && (!Array.isArray(requested) || !requested.length)) throw new Error('请选择要扫描的章节');
      await assertContainedFile(np.root, np.chapters);
      const available = new Set((await fs.readdir(np.chapters)).filter(name => name.startsWith('chapter-') && name.endsWith('.md')).sort());
      const names = new Set(requested);
      if (requested === undefined) {
        for (const volume of meta.structure?.volumes || []) {
          for (const section of volume.sections || []) {
            for (const name of section.chapterFiles || []) if (available.has(name)) names.add(name);
          }
        }
        for (const name of available) names.add(name);
      }
      if (!names.size) throw new Error('当前小说没有可扫描的章节');
      const chapters = [];
      const sources = [];
      for (const name of names) {
        const file = chapterPath(np.root, name);
        if (!available.has(name)) throw new Error(`扫描章节不存在：${name}`);
        const content = await readProjectText(np.root, file);
        chapters.push({ content });
        sources.push({ name, hash: contentHashExact(content) });
      }
      if (!chapters.some(ch => ch.content.trim())) throw new Error('所选章节正文为空');
      const resources = {};
      for (const domain of ['characters', 'world', 'factions', 'timeline', 'outlines', 'style']) {
        await captureDirectory(np.root, domain, resources);
      }
      const originalHints = await readOptionalProjectText(np.root, path.join(np.root, 'sources/analysis-hints.md'));
      return { chapters, metadata: { title: meta.title, fanwork: meta.fanwork,
        analysisHints: `${originalHints ? `【原始作者线索】\n${originalHints}\n\n` : ''}【现有正式资料；用于身份对应和补充，保留作者限制、有效资料、必要限定与原有依据】\n${JSON.stringify(resources, null, 2)}\n\n【本次章节范围与原文件】\n${JSON.stringify(sources, null, 2)}`,
        importMeta: { existingChapterScan: { novelId, sourceNovelDir: np.root, chapterNames: [...names], sources, scope: requested === undefined ? 'all' : 'selected' } } } };
    });
  });
  return (service || new (require('./importSaga').ImportSagaService)()).start({ parsed: captured, targetNovelId: novelId });
}
module.exports = { scanExistingChapters };
