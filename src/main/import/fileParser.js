'use strict';

/**
 * File Parser — parse external novel files (.md, .txt, .epub) into chapters.
 *
 * Same-level chapter markers propose reviewable boundaries. Generic Markdown
 * headings, mixed levels and fenced code remain intact. Every source byte,
 * including prefix prose and title lines, stays in chapter content. All inferred
 * boundaries are marked unconfirmed and shown in the import preview.
 */

const fs = require('node:fs').promises;
const path = require('node:path');
const chatboxParser = require('./chatboxParser');
const chatboxDraftExtractor = require('./chatboxDraftExtractor');
const { contentHashExact } = require('../store/resourceIdentity');
const { captureParsed } = require('./sourceFingerprint');

const CHAPTER_PATTERNS = [
  /^第[一二三四五六七八九十百千万零〇\d]+回(?:\s|[:：]|$)/u,
  /^第[一二三四五六七八九十百千万零\d]+章/,
  /^第[一二三四五六七八九十百千万零\d]+话/,
  /^第[一二三四五六七八九十百千万零\d]+节/,
  /^Chapter\s+\d+/i,
  /^Chapter\s+[IVXLCDM]+/i,
  /^Chapitre\s+\d+/i,
  /^Kapitel\s+\d+/i,
  /^Глава\s+\d+/i,
  /^Episode\s+\w+/i,
  /^Part\s+\d+/i,
  /^Part\s+\w+/i,
  /^Act\s+\d+/i,
  /^Scene\s+\d+/i,
  /^Book\s+\w+/i,
  /^Volume\s+\w+/i,
  /^Section\s+\d+/i,
  /^第\s*[一二三四五六七八九十\d]+\s*卷/,
  /^卷\s*[一二三四五六七八九十\d]/,
  /^序章/,
  /^终章/,
  /^尾声/,
  /^楔子/,
  /^幕\s*[一二三四五六七八九十\d]/,
];

function isChapterStart(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 120) return false;
  for (const re of CHAPTER_PATTERNS) {
    if (re.test(trimmed)) return true;
  }
  if (/^[A-Z][A-Z\s]+\d*\s*$/.test(trimmed) && trimmed.length > 3 && trimmed.length < 80) return true;
  if (/^[IVXLCDM]+\.$/.test(trimmed) && trimmed.length > 1) return true;
  return false;
}

/**
 * Split text into chapters, but only when we can identify boundaries confidently.
 * Returns [{ title, content, confident }] where confident=false → UI shows warning.
 */
function splitIntoChapters(text) {
  // Headings are structural hints, never proof of chapter semantics. Keep source bytes.
  const lines = String(text).split(/(?<=\n)/u);
  const markers = [];
  let offset = 0;
  let fence = null;
  for (const line of lines) {
    const delimiter = line.trim().match(/^(`{3,}|~{3,})/u)?.[1];
    if (delimiter) { if (!fence) fence = delimiter[0]; else if (delimiter[0] === fence) fence = null; }
    if (!fence && !delimiter) {
      const heading = line.trim().match(/^(#{1,6})\s+(.+)$/u);
      const title = heading ? heading[2] : line.trim();
      if (isChapterStart(title)) markers.push({ title, offset, level: heading?.[1].length || 0 });
    }
    offset += line.length;
  }
  // Mixed hierarchy and single headings remain intact for author review.
  if (markers.length < 2 || new Set(markers.map(item => item.level)).size !== 1) {
    return [{ title: '', content: text, confident: false }];
  }
  const chapters = [];
  if (markers[0].offset > 0) chapters.push({ title: '前置正文', content: text.slice(0, markers[0].offset), confident: false });
  for (let i = 0; i < markers.length; i++) chapters.push({
    title: markers[i].title,
    content: text.slice(markers[i].offset, markers[i + 1]?.offset ?? text.length),
    confident: false,
  });
  return chapters;
}

// ---------- EPUB parser ----------

async function parseEpub(bytes) {
  const { EPub } = require('epub');
  const epub = new EPub(bytes);
  await epub.parse();
  const chapters = [];

  for (const item of epub.flow || []) {
    let text;
    try {
      text = await epub.getChapter(item.id);
    } catch {
      continue;
    }
    if (!text) continue;
    const plain = text
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (plain.length > 50) {
      chapters.push({
        title: item.title || `章节 ${chapters.length + 1}`,
        content: plain,
      });
    }
  }

  return {
    chapters,
    metadata: { title: epub.metadata?.title, author: epub.metadata?.creator },
  };
}

async function parseCapturedNovelFile(filePath, bytes) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.epub') return parseEpub(bytes);

  const text = bytes.toString('utf8');
  if ((ext === '.html' || ext === '.htm') && chatboxParser.isLikelyChatboxHtml(text)) {
    const transcript = chatboxParser.parseChatboxHtml(text);
    if (!transcript.messages.some((msg) => String(msg.content || '').trim())) {
      throw new Error('Chatbox HTML 中没有可整理的对话正文');
    }
    const extracted = await chatboxDraftExtractor.extractFinalDraftFromChatbox(transcript);
    const analysisHints = chatboxParser.buildAnalysisHints(transcript);
    return {
      chapters: extracted.chapters,
      metadata: {
        title: extracted.title || transcript.title || transcript.sessionTitles?.[0] || path.basename(filePath, ext),
        analysisHints,
        importMeta: {
          sourceType: transcript.sourceType,
          messageCount: transcript.messages.length,
          sessionTitles: transcript.sessionTitles,
          extractedAt: new Date().toISOString(),
          notes: extracted.notes || '',
          selectionAudit: extracted.selectionAudit,
          analysisHintChars: analysisHints.length,
        },
      },
    };
  }

  return { chapters: splitIntoChapters(text), metadata: {} };
}

// ---------- Public API ----------

async function parseNovelFile(filePath) {
  const bytes = await fs.readFile(filePath);
  const result = await parseCapturedNovelFile(filePath, bytes);
  return captureParsed(
    [filePath],
    [contentHashExact(bytes)],
    result,
  );
}

async function parseNovelFiles(filePaths) {
  const allChapters = [];
  let metadata = {};
  const mergedImportMeta = {};
  const orderedPerFileHashes = new Array(filePaths.length);
  const sorted = filePaths.map((fp, selectionIndex) => ({ fp, selectionIndex }))
    .sort((a, b) => a.fp.localeCompare(b.fp) || a.selectionIndex - b.selectionIndex);

  for (const [sourceIndex, source] of sorted.entries()) {
    const { fp, selectionIndex } = source;
    const bytes = await fs.readFile(fp);
    orderedPerFileHashes[selectionIndex] = contentHashExact(bytes);
    const result = await parseCapturedNovelFile(fp, bytes);
    if (result.metadata?.title && !metadata.title) metadata = { ...result.metadata, analysisHints: metadata.analysisHints || '' };
    if (result.metadata?.analysisHints) {
      metadata.analysisHints = [metadata.analysisHints, `# 导入来源 ${sourceIndex + 1} · ${path.basename(fp)}\n\n${result.metadata.analysisHints}`].filter(Boolean).join('\n\n---\n\n');
    }
    if (result.metadata?.importMeta) {
      mergedImportMeta.selectionAudits = [...(mergedImportMeta.selectionAudits || []), ...(result.metadata.importMeta.selectionAudit ? [result.metadata.importMeta.selectionAudit] : [])];
      mergedImportMeta.sourceType = mergedImportMeta.sourceType || result.metadata.importMeta.sourceType;
      mergedImportMeta.messageCount = (mergedImportMeta.messageCount || 0) + (result.metadata.importMeta.messageCount || 0);
      mergedImportMeta.extractedAt = mergedImportMeta.extractedAt || result.metadata.importMeta.extractedAt;
      mergedImportMeta.notes = [mergedImportMeta.notes, result.metadata.importMeta.notes].filter(Boolean).join('\n');
      mergedImportMeta.sessionTitles = [
        ...(mergedImportMeta.sessionTitles || []),
        ...(result.metadata.importMeta.sessionTitles || []),
      ];
    }
    allChapters.push(...result.chapters);
  }

  if (mergedImportMeta.sourceType) metadata.importMeta = mergedImportMeta;
  return captureParsed(filePaths, orderedPerFileHashes, {
    chapters: allChapters,
    metadata,
  });
}

module.exports = { parseNovelFile, parseNovelFiles, splitIntoChapters };
