import { styleEdit } from '../domain/styleEnvelope.mjs';
function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function ensurePlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return value;
}

function ensureArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 数组`);
  }
  return value;
}

function buildCharacterDrafts(parsed) {
  const items = ensureArray(parsed, '角色数据');
  const seen = new Set();
  return items.map((item, index) => {
    ensurePlainObject(item, `第 ${index + 1} 个角色`);
    const next = { ...item };
    const id = normalizeText(next.id);
    if (!id) throw new Error(`第 ${index + 1} 个角色缺少固定 id；请为新增角色填写唯一 id`);
    if (seen.has(id)) throw new Error(`角色 ID 重复: ${id}`);
    seen.add(id);
    next.id = id;
    return next;
  });
}

export async function saveDataTabEdit({
  mana,
  novelId,
  dataType,
  editText,
  outlineCurrentFile,
  draft,
}) {
  if (!mana?.novel || !novelId) throw new Error('未打开小说项目，无法保存');

  if (!mana.novel.commitManualDraft || !draft) throw new Error('缺少原始草稿版本，不能覆盖保存');
  if (draft.novelId !== novelId || draft.dataType !== dataType) throw new Error('草稿身份不匹配');
  let value = ['style', 'outline'].includes(dataType) ? editText : JSON.parse(editText);
  if(dataType==='style')value=styleEdit(value,typeof draft.baseline==='string'?draft.baseline:'');
  if (dataType === 'characters') value = buildCharacterDrafts(value);
  if (['assets', 'timeline'].includes(dataType)) ensureArray(value, '资料');
  if (dataType === 'world') ensurePlainObject(value, '世界观');
  const receipt = await mana.novel.commitManualDraft(novelId, {
    novelId, dataType, baseline: draft.baseline, value, draftId: draft.id,
    revision: draft.revision, resourcePath: draft.resourcePath,
  });
  if (!receipt?.committed || receipt.draftId !== draft.id || receipt.revision !== draft.revision) throw new Error('保存回执与草稿版本不匹配');
  return { message: '已保存', refresh: true, receipt };
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
// Advance only submitted changes. Concurrent neighbors in the receipt were not
// displayed edits and must not become deletion or replacement permissions.
export function advanceDraftBaseline(submitted, snapshot) {
  if (!['characters', 'assets', 'timeline'].includes(submitted.dataType)) return snapshot;
  const value = JSON.parse(submitted.text);
  const before = new Map(submitted.baseline.map(item => [item.id, item]));
  const after = new Map(value.map(item => [item.id, item]));
  const committed = new Map(snapshot.map(item => [item.id, item]));
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (stable(before.get(id)) === stable(after.get(id))) continue;
    if (after.has(id)) before.set(id, committed.get(id)); else before.delete(id);
  }
  return value.map(item => before.get(item.id));
}
