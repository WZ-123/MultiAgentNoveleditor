'use strict';

const JSON5 = require('json5');
const { createNativeCodexProvider } = require('../codex-runtime/nativeProvider');

async function resolveProvider() {
  return createNativeCodexProvider({}, { skillName: 'mana-import-enrichment' });
}

function parseJsonFromText(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('AI 未返回整理结果');

  const candidates = _buildJsonCandidates(raw);
  const errors = [];
  for (const candidate of candidates) {
    const parsed = _tryParseJsonCandidate(candidate, errors);
    if (parsed.ok) return parsed.value;
  }
  const detail = errors.find(Boolean) || '无法定位 JSON 对象';
  throw new Error(`AI 返回的 Chatbox 整理结果不是有效 JSON: ${detail}`);
}

function _buildJsonCandidates(raw) {
  const candidates = [];
  const add = (value) => {
    const text = String(value || '').trim();
    if (text && !candidates.includes(text)) candidates.push(text);
  };

  add(raw);
  const fenceRe = /```(?:json|json5)?\s*([\s\S]*?)```/gi;
  let fence;
  while ((fence = fenceRe.exec(raw))) add(fence[1]);
  const strippedFence = _stripDanglingCodeFence(raw);
  add(strippedFence);
  add(_extractBalancedObject(raw));
  add(_extractBalancedObject(strippedFence));

  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) add(raw.slice(first, last + 1));
  const strippedFirst = strippedFence.indexOf('{');
  const strippedLast = strippedFence.lastIndexOf('}');
  if (strippedFirst >= 0 && strippedLast > strippedFirst) add(strippedFence.slice(strippedFirst, strippedLast + 1));
  return candidates;
}

function _stripDanglingCodeFence(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json|json5)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

function _extractBalancedObject(text) {
  const source = String(text || '');
  let start = -1;
  let depth = 0;
  let quote = '';
  let escape = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) return source.slice(start, i + 1);
    }
  }
  return '';
}

function _tryParseJsonCandidate(candidate, errors = []) {
  const attempts = [
    candidate,
    _repairJsonCandidate(candidate),
  ].filter(Boolean);
  for (const attempt of [...new Set(attempts)]) {
    try {
      return { ok: true, value: JSON.parse(attempt) };
    } catch (err) {
      errors.push(err.message);
    }
    try {
      return { ok: true, value: JSON5.parse(attempt) };
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { ok: false };
}

function _repairJsonCandidate(candidate) {
  // JSON5 handles trailing syntax commas; never remove comma/brace text inside strings.
  return _escapeBareControlCharsInStrings(String(candidate || '').replace(/^\uFEFF/, ''));
}

function _escapeBareControlCharsInStrings(text) {
  let out = '';
  let quote = '';
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!quote) {
      out += ch;
      if (ch === '"' || ch === "'") quote = ch;
      continue;
    }

    if (escape) {
      out += ch;
      escape = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escape = true;
      continue;
    }
    if (ch === quote) {
      out += ch;
      quote = '';
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0 && code < 32) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeChapter(raw, index) {
  const title = String(raw?.title || '').trim() || (index === 0 ? '从 Chatbox 整理的正文' : `章节 ${index + 1}`);
  const content = String(raw?.content || '');
  if (!content.trim()) return null;
  return { title, content, confident: false };
}

function normalizeExtraction(parsed, fallbackTitle) {
  let chapters = Array.isArray(parsed?.chapters)
    ? parsed.chapters.map(normalizeChapter).filter(Boolean)
    : [];
  if (chapters.length === 0) {
    const content = String(parsed?.content || parsed?.text || '').trim();
    if (content) chapters.push({ title: '从 Chatbox 整理的正文', content, confident: false });
  }
  if (chapters.length === 0) throw new Error('AI 没有从 Chatbox 对话中整理出可导入正文');

  return {
    title: String(parsed?.title || fallbackTitle || 'Chatbox 导入作品').trim(),
    chapters,
    notes: String(parsed?.notes || '').trim(),
  };
}

async function extractFinalDraftFromChatbox(transcript) {
  const { provider, tier } = await resolveProvider();
  try { return await require('./chatboxSelection').selectFinalDraft(transcript, async prompt => {
    const result = await provider.sendMessage({ system: '', messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [], tier });
    const rawOutput = (result.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    try { return parseJsonFromText(rawOutput); }
    catch (cause) { throw Object.assign(new Error('Chatbox 版本选择结果无法无损解析，未导入正文'), { code: 'chatbox_json_unrecoverable', recovery: { rawOutput, cause: cause.message } }); }
  }); } catch (error) {
    const path = require('node:path');
    const id = require('node:crypto').randomUUID();
    const file = path.join(require('../store/paths').paths().root, 'import-diagnostics', `${id}.json`);
    const recovery = { schemaVersion: 1, at: new Date().toISOString(), source: transcript, error: { code: error.code, message: error.message }, recovery: error.recovery || null };
    try {
      await require('../store/atomicFile').rawAtomicWriteFile(file, JSON.stringify(recovery, null, 2));
      error.recovery = { ...(error.recovery || {}), diagnosticFile: file };
      error.message += `；原始来源与失败材料已保存在 ${file}`;
    } catch (storageError) { error.message += `；失败材料保存失败：${storageError.message}`; }
    throw error;
  }
}

module.exports = {
  extractFinalDraftFromChatbox,
  normalizeExtraction,
  parseJsonFromText,
  _internal: {
    _buildJsonCandidates,
    _extractBalancedObject,
    _stripDanglingCodeFence,
    _repairJsonCandidate,
    _escapeBareControlCharsInStrings,
  },
};
