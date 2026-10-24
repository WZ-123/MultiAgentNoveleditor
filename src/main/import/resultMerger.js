'use strict';

/**
 * Lossless source transport. Semantic integration belongs to native Codex.
 *
 * No entity or fact merging happens in this module.
 */

const MAX_CHUNK_CHARS = 40000;

/**
 * Split text at natural boundaries (chapter headers, then paragraphs).
 * Returns array of { index, title, text } where title is a chapter range description.
 */
function splitIntoChunks(text, maxChars = MAX_CHUNK_CHARS) {
  if (!Number.isInteger(maxChars) || maxChars < 2) throw new Error('chunk budget must be at least 2');
  const source = String(text || '');
  const chunks = [];
  let offset = 0;
  while (offset < source.length) {
    let end = Math.min(source.length, offset + maxChars);
    if (end < source.length) {
      const boundary = source.lastIndexOf('\n', end - 1);
      if (boundary > offset + Math.floor(maxChars / 2)) end = boundary + 1;
      // Do not split a UTF-16 surrogate pair.
      if (/[\uD800-\uDBFF]/u.test(source[end - 1])) end--;
    }
    const piece = source.slice(offset, end);
    chunks.push({ index: chunks.length, title: piece.match(/^#{1,3}\s*(.+)/m)?.[1]?.slice(0, 30) || `片段 ${chunks.length + 1}`,
      text: piece, sourceStart: offset, sourceEnd: end });
    offset = end;
  }
  return chunks.length ? chunks : [{ index: 0, title: '全文', text: '', sourceStart: 0, sourceEnd: 0 }];
}

module.exports = { splitIntoChunks };
