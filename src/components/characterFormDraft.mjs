import { createDraftId } from './manualDraftIdentity.mjs';
export function createCharacterDraft(character) {
  return {
    ...character,
    original: structuredClone(character),
    draftId: createDraftId(),
    revision: 0,
    aliasesText: Array.isArray(character.aliases) ? character.aliases.join('、') : String(character.aliases || ''),
    relationshipRows: Array.isArray(character.relationships) ? structuredClone(character.relationships)
      : Object.entries(character.relationships || {}).map(([withId, value]) => typeof value === 'object' && value !== null
        ? { ...value, with: value.with || withId, type: value.type || value.summary || '' }
        : { with: withId, type: String(value ?? '') }),
    skinRows: structuredClone(character.skins || []),
    attributeRows: Object.entries(character.attributes || {}).map(([key, raw]) => ({ key, raw,
      value: typeof raw === 'string' ? raw : JSON.stringify(raw), originalText: typeof raw === 'string' ? raw : JSON.stringify(raw) })),
    edited: {},
  };
}
export function finishCharacterDraft(character, draft) {
  const next = structuredClone(character);
  for (const field of Object.keys(draft.edited || {})) {
    if (field === 'aliasesText') next.aliases = String(draft.aliasesText).split(/[、\n]+/).map(s => s.trim()).filter(Boolean);
    else if (field === 'relationshipRows') next.relationships = draft.relationshipRows;
    else if (field === 'skinRows') next.skins = draft.skinRows;
    else if (field === 'attributeRows') {
      next.attributes = Object.fromEntries(draft.attributeRows.filter(row => row.key.trim()).map(row => [row.key.trim(),
        row.value === row.originalText ? row.raw : row.value]));
    } else if (field === 'isOriginal' && draft.isOriginal === undefined) delete next.isOriginal;
    else next[field] = draft[field];
  }
  return next;
}
