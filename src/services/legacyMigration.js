/** Legacy browser caches are unowned source artifacts until the user selects a
 * destination. Opening a project only inspects; it never decides ownership. */
export function inspectLegacySource() {
  const chaptersRaw = localStorage.getItem('mana-chapters-v1') || '';
  const styleRaw = localStorage.getItem('mana-style-memory-v1') || '';
  if (!chaptersRaw && !styleRaw) return null;
  const priorTargetIds = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith('mana-migrated-to-novel-') && localStorage.getItem(key) === '1') priorTargetIds.push(key.slice('mana-migrated-to-novel-'.length));
  }
  return { chaptersRaw, styleRaw, priorTargetIds };
}
export async function migrateLegacyToNovel(novelId, { confirmed = false, source = inspectLegacySource() } = {}) {
  if (!source || !confirmed) return null;
  if (source.priorTargetIds?.length && (source.priorTargetIds.length !== 1 || source.priorTargetIds[0] !== novelId)) throw new Error('旧版迁移标记指向其他作品，请先核对这些作品；原缓存未改动');
  return window.mana.novel.importLegacy({ novelId, source: { chaptersRaw: source.chaptersRaw, styleRaw: source.styleRaw }, confirmed: true });
}

export async function resumeLegacyToNovel(novelId) {
  return window.mana.novel.importLegacy({ novelId, confirmed: true, resume: true });
}
