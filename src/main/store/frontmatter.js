'use strict';

/**
 * Frontmatter utilities: parse, serialize, and read from file (partial read).
 *
 * Format:
 *   ---
 *   title: 苟利国家生死以
 *   volume: 1
 *   section: 1
 *   ---
 *
 *   # 苟利国家生死以
 *   body...
 */

const fs = require('node:fs');
const fsp = require('node:fs').promises;

const FM_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n){0,2}/;

/**
 * Parse YAML-like frontmatter from a string.
 * Supports simple key: value (no nesting, no arrays).
 * @param {string} text
 * @returns {{ metadata: object|null, body: string }}
 */
function parseFrontmatter(text) {
  const m = FM_RE.exec(text);
  if (!m) return { metadata: null, body: text };

  const metadata = {};
  const known = new Set(['title', 'volume', 'section', 'chapter', 'format']);
  let identified = false;
  let indentation = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const leading = line.match(/^[ \t]*/)[0];
    if (indentation == null) indentation = leading;
    else if (indentation !== leading) return { metadata: null, body: text };
    const kv = line.slice(leading.length).match(/^([A-Za-z_][A-Za-z0-9_-]*)[:：][ \t]*(.*?)\s*$/);
    if (!kv || Object.hasOwn(metadata, kv[1])) return { metadata: null, body: text };
    const token = kv[2];
    let val = token;
    if (token.startsWith('"')) {
      try { val = JSON.parse(token); } catch { return { metadata: null, body: text }; }
      if (typeof val !== 'string') return { metadata: null, body: text };
    } else if (token.startsWith("'")) {
      if (!token.endsWith("'")) return { metadata: null, body: text };
      val = token.slice(1, -1).replace(/''/g, "'");
    } else if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(token)) {
      val = Number(token);
      if (!Number.isFinite(val)) return { metadata: null, body: text };
    } else if (/^[\[\]{}|>]/.test(token)) {
      // Unsupported YAML stays in the document, never silently discarded.
      return { metadata: null, body: text };
    }
    Object.defineProperty(metadata, kv[1], { value: val, enumerable: true, writable: true, configurable: true });
    if (known.has(kv[1]) && (kv[1] !== 'format' || val === 'mana-chapter-v1')) identified = true;
  }
  if (!identified || !Object.keys(metadata).length) return { metadata: null, body: text };
  const body = text.slice(m[0].length);
  return { metadata, body };
}

/**
 * Serialize metadata into frontmatter string.
 * @param {object} metadata
 * @param {string} body
 * @returns {string}
 */
function serializeFrontmatter(metadata, body) {
  if (!metadata || Object.keys(metadata).length === 0) return body;
  const lines = ['---'];
  const identified = ['title', 'volume', 'section', 'chapter'].some(key => Object.hasOwn(metadata, key) && metadata[key] != null)
    || Object.hasOwn(metadata, 'format') && metadata.format === 'mana-chapter-v1';
  if (!identified) {
    if (metadata.format != null) throw new Error('Unsupported frontmatter format');
    lines.push('format: mana-chapter-v1');
  }
  for (const [k, v] of Object.entries(metadata)) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k)) throw new Error('Invalid frontmatter key');
    if (v != null) {
      if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) throw new Error('Frontmatter values must be strings or numbers');
      lines.push(`${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`);
    }
  }
  lines.push('---');
  // The separator belongs to the envelope, never to the caller's body. Always
  // supply it, including when the body itself starts with intentional blanks.
  return lines.join('\n') + '\n\n' + (body || '');
}

/**
 * Read only the frontmatter from a file (reads first 2KB).
 * Returns null if file doesn't exist or has no frontmatter.
 * @param {string} filePath
 * @returns {{ metadata: object|null, bodyStart: number }|null}
 */
function readFrontmatterFromFileSync(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(2048);
    const bytesRead = fs.readSync(fd, buf, 0, 2048, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytesRead);
    const result = parseFrontmatter(head);
    if (!result.metadata) return null;
    // bodyStart = length of the frontmatter block (including ---\n)
    const m = FM_RE.exec(head);
    const bodyStart = m ? m[0].length : 0;
    return { metadata: result.metadata, bodyStart };
  } catch {
    return null;
  }
}

/**
 * Async version: read frontmatter from file.
 * @param {string} filePath
 * @returns {Promise<{metadata: object|null, bodyStart: number}|null>}
 */
async function readFrontmatterFromFile(filePath) {
  try {
    const fd = await fsp.open(filePath, 'r');
    const buf = Buffer.alloc(2048);
    const { bytesRead } = await fd.read(buf, 0, 2048, 0);
    await fd.close();
    const head = buf.toString('utf8', 0, bytesRead);
    const result = parseFrontmatter(head);
    if (!result.metadata) return null;
    const m = FM_RE.exec(head);
    const bodyStart = m ? m[0].length : 0;
    return { metadata: result.metadata, bodyStart };
  } catch {
    return null;
  }
}

/**
 * Compute the next available insertion filename between two existing files.
 * Example: between "chapter-001.md" and "chapter-002.md" → "chapter-001a.md"
 *          between "chapter-001a.md" and "chapter-002.md" → "chapter-001b.md"
 * @param {string[]} existingFiles - sorted list of filenames
 * @param {number} insertAfterIndex - index in the sorted list to insert after
 * @returns {string}
 */
function computeNextInsertName(existingFiles, insertAfterIndex) {
  const sorted = [...existingFiles].sort((a, b) => a.localeCompare(b));
  const after = sorted[insertAfterIndex] || sorted[sorted.length - 1] || 'chapter-000.md';
  const base = after.replace(/\.md$/i, '');
  const existingSet = new Set(sorted);

  // Try single letter a-z, then double aa, ab, ...
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (const ch of letters) {
    const candidate = `${base}${ch}.md`;
    if (!existingSet.has(candidate)) return candidate;
  }
  // Double letters
  for (const a of letters) {
    for (const b of letters) {
      const candidate = `${base}${a}${b}.md`;
      if (!existingSet.has(candidate)) return candidate;
    }
  }
  // Fallback: timestamp
  return `${base}-${Date.now().toString(36)}.md`;
}

module.exports = {
  parseFrontmatter,
  serializeFrontmatter,
  readFrontmatterFromFile,
  readFrontmatterFromFileSync,
  computeNextInsertName,
};
