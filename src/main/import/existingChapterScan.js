'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const novels = require('../store/novels');
const storage = require('../store/projectTransactions');
const { assertChapterName } = require('../store/resourceIdentity');
const { assertContainedFile, listCharacterFiles } = require('../store/entityIdentity');

// Capture once under the project boundary. Analysis reads this immutable source;
// the ordinary import review and merge continue to own all formal writes.
async function scanExistingChapters(novelId, options = {}, service) {
  const captured = await novels.withProjectIdentity(novelId, async () => {
    const np = await novels.pathsFor(novelId);
    return storage.transaction(np.root, async () => {
      const meta = JSON.parse(await fs.readFile(np.novelMeta, 'utf8'));
      const available = (await fs.readdir(np.chapters)).filter(name => name.startsWith('chapter-') && name.endsWith('.md')).sort();
      const requested = options.chapterNames;
      if (requested !== undefined && (!Array.isArray(requested) || !requested.length)) throw new Error('请选择要扫描的章节');
      const ordered = (meta.structure?.volumes || []).flatMap(v => (v.sections || []).flatMap(s => s.chapterFiles || []));
      const names = requested === undefined ? [...new Set([...ordered.filter(name => available.includes(name)), ...available])] : [...new Set(requested.map(assertChapterName))];
      if (!names.length) throw new Error('当前小说没有可扫描的章节');
      const chapters = [];
      const sources = [];
      for (const name of names) {
        if (!available.includes(name)) throw new Error(`扫描章节不存在：${name}`);
        const file = path.join(np.chapters, name);
        await assertContainedFile(np.root, file);
        const content = await fs.readFile(file, 'utf8');
        chapters.push({ content });
        sources.push({ name, hash: crypto.createHash('sha256').update(content).digest('hex') });
      }
      if (!chapters.some(ch => ch.content.trim())) throw new Error('所选章节正文为空');
      const resources = {};
      const cards = new Set(await listCharacterFiles(np.root));
      async function captureDirectory(domain) {
        let files;
        try { files = await fs.readdir(path.join(np.root, domain), { withFileTypes: true }); }
        catch (error) { if (error.code === 'ENOENT') return; throw error; }
        for (const entry of files.sort((a, b) => a.name.localeCompare(b.name))) {
          // Legacy and hashed memories are private to the character, not scan hints.
          if (domain === 'characters' && (entry.name.toLowerCase() === '.memories' || (entry.name.endsWith('.json') && !cards.has(entry.name)))) continue;
          if (domain !== 'characters' && entry.name.endsWith('.memory.json')) continue;
          const relative = `${domain}/${entry.name}`;
          const file = path.join(np.root, relative);
          await assertContainedFile(np.root, file);
          if (entry.isDirectory()) await captureDirectory(relative);
          else if (entry.isFile() && ['.md', '.json', '.jsonl'].includes(path.extname(entry.name))) resources[relative] = await fs.readFile(file, 'utf8');
        }
      }
      for (const domain of ['characters', 'world', 'factions', 'timeline', 'outlines', 'style']) await captureDirectory(domain);
      const hintsFile = path.join(np.root, 'sources/analysis-hints.md');
      await assertContainedFile(np.root, hintsFile);
      let originalHints = '';
      try { originalHints = await fs.readFile(hintsFile, 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return { chapters, metadata: { title: meta.title, fanwork: meta.fanwork,
        analysisHints: `${originalHints ? `【原始作者线索】\n${originalHints}\n\n` : ''}【现有正式资料；用于身份对应和补充，保留作者限制、有效资料、必要限定与原有依据】\n${JSON.stringify(resources, null, 2)}\n\n【本次章节范围与原文件】\n${JSON.stringify(sources, null, 2)}`,
        importMeta: { existingChapterScan: { novelId, sourceNovelDir: storage.canonicalRoot(np.root), chapterNames: names, sources, scope: requested === undefined ? 'all' : 'selected' } } } };
    });
  });
  return (service || new (require('./importSaga').ImportSagaService)()).start({ parsed: captured, targetNovelId: novelId });
}
module.exports = { scanExistingChapters };
