'use strict';

// Provenance checks only: a matching quote does not prove the assertion.
function anchorQuote(quote, sourceText) {
  if (sourceText.includes(quote)) return { quote, quoteExists: true };
  // Recover only a unique whitespace-only formatting difference, using the
  // original source bytes. Never repair changed wording or punctuation.
  const chars = [], offsets = [];
  for (let i = 0; i < sourceText.length; i++) if (!/\s/u.test(sourceText[i])) { chars.push(sourceText[i]); offsets.push(i); }
  const needle = quote.replace(/\s/gu, ''), haystack = chars.join('');
  const at = needle ? haystack.indexOf(needle) : -1;
  if (at >= 0 && haystack.indexOf(needle, at + 1) < 0) {
    return { quote: sourceText.slice(offsets[at], offsets[at + needle.length - 1] + 1), modelQuote: quote, quoteExists: true, anchoring: 'unique-whitespace-match' };
  }
  return { quote, quoteExists: false };
}
function checkFieldEvidence(evidence, sourceText) {
  const source = String(sourceText || '');
  const quotes = typeof evidence === 'string' ? [evidence] : [evidence?.quote,
    ...(Array.isArray(evidence?.additionalQuotes) ? evidence.additionalQuotes : [])];
  const citations = [...new Set(quotes.filter(q => typeof q === 'string' && q.trim()))]
    .map(quote => anchorQuote(quote, source));
  if (Array.isArray(evidence?.ranges)) {
    const lines = source.split('\n');
    const offsets = []; let offset = 0;
    for (const line of lines) { offsets.push(offset); offset += line.length + 1; }
    for (const range of evidence.ranges) {
      const valid = Array.isArray(range) && range.length === 2 && range.every(Number.isInteger) && range[0] >= 1 && range[1] >= range[0] && range[1] <= lines.length;
      const quote = valid ? lines.slice(range[0] - 1, range[1]).join('\n') : '';
      citations.push({quote,quoteExists:valid && !!quote.trim(),sourceLines:range,...(valid ? {sourceStart:offsets[range[0]-1]} : {})});
    }
  }
  return { quote: citations[0]?.quote || '', citations,
    quoteExists: citations.length > 0 && citations.every(item => item.quoteExists),
    evidence: evidence ?? null };
}
module.exports = { checkFieldEvidence };
