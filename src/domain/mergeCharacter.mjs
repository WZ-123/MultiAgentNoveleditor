// Chapter scans supplement both character cards and world metadata.
export function preserveScanData(old, card) {
  if (!old) return card;
  const candidate = { ...old, ...card, evidence: { ...old.evidence, ...card.evidence }, _analysisCandidates: { ...old._analysisCandidates, ...card._analysisCandidates },
    _importAuthorConstraints: [...new Set([...(old._importAuthorConstraints || []), ...(card._importAuthorConstraints || [])])],
    _factReviewHistory: [...new Set([...(old._factReviewHistory || []), old._factReviewId, ...(card._factReviewHistory || [])].filter(Boolean))] };
  for (const [field, entries] of Object.entries(old._analysisCandidates || {})) candidate._analysisCandidates[field] = [...entries, ...(card._analysisCandidates?.[field] || [])].filter((entry, index, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(entry)) === index);
  for (const [key, value] of Object.entries(old)) {
    if (!key.startsWith('_') && key !== 'evidence' && (card[key] == null || card[key] === '' || Array.isArray(card[key]) && !card[key].length) && !card._analysisCandidates?.[key]?.length) candidate[key] = value;
  }
  return candidate;
}

// The reviewed preview and the host decision must use the same target and bytes.
export function mergeCharacterContent(card, characterId, original, chapterScan) {
  const candidate = chapterScan ? preserveScanData(original, card) : card;
  return JSON.stringify({ schemaVersion: 1, ...candidate, id: characterId }, null, 2);
}
