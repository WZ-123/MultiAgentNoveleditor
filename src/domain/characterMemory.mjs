export const CHARACTER_MEMORY_CATEGORIES = Object.freeze([
  'factsKnown',
  'emotionalMemory',
  'relationshipDeltas',
  'unresolvedIntentions',
  'privateMisbeliefs',
]);

export function emptyCharacterMemory(characterId) {
  return {
    schemaVersion: 1,
    characterId,
    lastUpdatedChapterRef: '',
    ...Object.fromEntries(CHARACTER_MEMORY_CATEGORIES.map(category => [category, []])),
  };
}
