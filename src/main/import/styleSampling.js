'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { snapshot } = require('./resourcePlan');
const { parseFrontmatter } = require('../store/frontmatter');
const TARGET_CHARACTERS = 50000;
const characters = text => Array.from(text).length;
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

// Endpoints are UTF-16 offsets on code-point boundaries; emoji and CJK survive.
function windows(text, budget) {
  const points = Array.from(text);
  if (!budget || !points.length) return [];
  if (points.length <= budget) return [{ text, start: 0, end: text.length }];
  const count = budget >= 6000 ? 3 : budget >= 2500 ? 2 : 1;
  const lengths = Array.from({ length: count }, (_, index) => Math.floor(budget / count) + (index < budget % count ? 1 : 0));
  const offsets = [0];
  for (const point of points) offsets.push(offsets.at(-1) + point.length);
  let used = 0;
  return lengths.map((length, index) => {
    const gap = count === 1 ? Math.floor((points.length - budget) / 2) : Math.round(index * (points.length - budget) / (count - 1));
    const start = used + gap; used += length;
    return { text: points.slice(start, start + length).join(''), start: offsets[start], end: offsets[start + length] };
  });
}
function appendSegment(lines, lineMap, text, header, originalLineStart) {
  if (lines.length) { lines.push(''); lineMap.push(null); }
  lines.push(header); lineMap.push(null);
  const sampleLineStart = lines.length + 1;
  const content = text.split('\n');
  lines.push(...content);
  lineMap.push(...content.map((_, index) => originalLineStart + index));
  return { sampleLineStart, sampleLineEnd: lines.length };
}

// Raw import sources have no chapter registry. Preserve physical line mapping.
function sampleText(source, { limit = TARGET_CHARACTERS } = {}) {
  if (typeof source !== 'string') throw new Error('文风来源必须是文本');
  if (!Number.isInteger(limit) || limit < 1) throw new Error('无效的文风采集字数');
  const totalCharacters = characters(source);
  if (totalCharacters <= limit) {
    return { source, totalCharacters, sampledCharacters: totalCharacters, limited: false,
      lineMap: source.split('\n').map((_, index) => index + 1),
      segments: [{ originalStart: 0, originalEnd: source.length, originalLineStart: 1, originalLineEnd: source.split('\n').length, sampleLineStart: 1, sampleLineEnd: source.split('\n').length }] };
  }
  const lines = [], lineMap = [], segments = [];
  for (const piece of windows(source, limit)) {
    const originalLineStart = lineAt(source, piece.start), originalLineEnd = lineAt(source, piece.end);
    const located = appendSegment(lines, lineMap, piece.text,
      `【分散采集片段；原文行 ${originalLineStart}—${originalLineEnd}；UTF-16位置 ${piece.start}—${piece.end}】`, originalLineStart);
    segments.push({ originalStart: piece.start, originalEnd: piece.end, originalLineStart, originalLineEnd, ...located });
  }
  return { source: lines.join('\n'), totalCharacters, sampledCharacters: limit, limited: true, lineMap, segments };
}
function distributed(items, count) {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, index) => items[Math.round(index * (items.length - 1) / (count - 1))]);
}
function allocate(entries, limit) {
  const budgets = new Map(entries.map(entry => [entry.name, 0]));
  let remaining = Math.min(limit, entries.reduce((sum, entry) => sum + entry.characters, 0));
  while (remaining > 0) {
    const active = entries.filter(entry => budgets.get(entry.name) < entry.characters);
    if (!active.length) break;
    const share = Math.max(1, Math.floor(remaining / active.length));
    for (const entry of active) {
      const added = Math.min(share, entry.characters - budgets.get(entry.name), remaining);
      budgets.set(entry.name, budgets.get(entry.name) + added); remaining -= added;
    }
  }
  return budgets;
}
async function sampleProject(root, options = {}) {
  if(options.coverage!==undefined&&!['sample','full'].includes(options.coverage))throw new Error('无效的文风采集范围');
  const full = options.coverage === 'full';
  if(full&&options.chapterNames!==undefined)throw new Error('全量采集不能同时指定抽样章节');
  const limit = full ? Number.MAX_SAFE_INTEGER : TARGET_CHARACTERS;
  const files = (await fs.readdir(path.join(root, 'chapters'))).filter(file => file.endsWith('.md')).sort();
  const mode = options.chapterNames === undefined ? 'auto' : 'manual';
  let requested;
  if (mode === 'manual') {
    if (!Array.isArray(options.chapterNames) || options.chapterNames.some(name => typeof name !== 'string' || path.basename(name) !== name || name.includes('\\') || !name.endsWith('.md'))) throw new Error('无效的采集章节');
    requested = [...new Set(options.chapterNames)];
    if (requested.length !== options.chapterNames.length) throw new Error('采集章节不能重复');
    if (requested.some(name => !files.includes(name))) throw new Error('选择的采集章节已不存在，请刷新后重选');
  }
  const entries = [];
  for (const name of files) {
    const baseline = await snapshot(root, `chapters/${name}`);
    if (baseline.before === null) throw new Error('采集期间章节已变化，请刷新后重试');
    const parsed = parseFrontmatter(baseline.before), body = parsed.body;
    const hasProse = body.split(/\r?\n/u).some(line => line.trim() && !/^\s*#{1,6}(?:\s|$)/u.test(line));
    entries.push({ name, title: parsed.metadata?.title || name, characters: hasProse ? characters(body) : 0,
      body, bodyStart: baseline.before.length - body.length, baseline });
  }
  let selected = mode === 'manual' ? entries.filter(entry => requested.includes(entry.name) && entry.characters) : entries.filter(entry => entry.characters);
  if (!full && mode === 'auto' && selected.length > 24) {
    const candidates = selected;
    selected = distributed(candidates, 24);
    let available = selected.reduce((sum, entry) => sum + entry.characters, 0);
    const picked = new Set(selected.map(entry => entry.name));
    // Add short chapters until enough material is available, preserving spread.
    const remaining = candidates.filter(entry => !picked.has(entry.name));
    const ordering = [];
    for (let stride = 1; stride < remaining.length * 2; stride *= 2) {
      for (const entry of distributed(remaining, Math.min(stride + 1, remaining.length))) if (!ordering.includes(entry)) ordering.push(entry);
    }
    for (const entry of [...ordering, ...remaining]) {
      if (available >= limit) break;
      if (selected.includes(entry)) continue;
      selected.push(entry); available += entry.characters;
    }
    selected.sort((a, b) => files.indexOf(a.name) - files.indexOf(b.name));
  }
  const budgets = allocate(selected, limit);
  const lines = [], lineMap = [], segments = [], sourceBaselines = [];
  for (const entry of selected) {
    const budget = budgets.get(entry.name);
    if (!budget) continue;
    sourceBaselines.push(entry.baseline);
    for (const piece of windows(entry.body, budget)) {
      const originalStart = entry.bodyStart + piece.start, originalEnd = entry.bodyStart + piece.end;
      const originalLineStart = lineAt(entry.baseline.before, originalStart), originalLineEnd = lineAt(entry.baseline.before, originalEnd);
      const located = appendSegment(lines, lineMap, piece.text,
        `【来源章节：${entry.name}；原文行 ${originalLineStart}—${originalLineEnd}；UTF-16位置 ${originalStart}—${originalEnd}】`, originalLineStart);
      segments.push({ file: entry.name, originalStart, originalEnd, originalLineStart, originalLineEnd, characters: characters(piece.text), ...located });
    }
  }
  const sampledCharacters = [...budgets.values()].reduce((sum, value) => sum + value, 0);
  const chapters = entries.map(entry => ({ name: entry.name, title: entry.title, characters: entry.characters,
    selected: mode === 'manual' ? requested.includes(entry.name) : !!budgets.get(entry.name), selectedCharacters: budgets.get(entry.name) || 0 }));
  const sampling = { schemaVersion: 1, mode, coverage:full?'full':'sample', targetCharacters: full?sampledCharacters:limit, sampledCharacters,
    sampledChapters: sourceBaselines.length, totalCharacters: entries.reduce((sum, entry) => sum + entry.characters, 0),
    chapters, segments, counting: 'Unicode code points; frontmatter excluded; source labels excluded' };
  return { source: lines.join('\n'), sampling, sourceBaselines, sourceFiles: mode === 'manual' ? requested.sort() : files, lineMap };
}
module.exports = { TARGET_CHARACTERS, sampleText, sampleProject };
