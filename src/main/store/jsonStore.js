'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const fsp = fs.promises;
const storage = require('./projectTransactions');

async function readJson(file, fallback = null) {
  try {
    const text = await fsp.readFile(file, 'utf8');
    return JSON.parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJson(file, data, options = {}) {
  const mode = options.mode == null ? undefined : options.mode;
  await storage.writeFile(file, JSON.stringify(data, null, 2), { mode });
  if (mode != null) {
    try { await fsp.chmod(file, mode); } catch { /* POSIX mode unavailable */ }
  }
}

async function listJsonFiles(dir) {
  try {
    const names = await fsp.readdir(dir);
    return names.filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function readAllJson(dir) {
  const files = await listJsonFiles(dir);
  const out = [];
  for (const file of files) {
    const obj = await readJson(file, null);
    if (obj && typeof obj === 'object') out.push(obj);
  }
  return out;
}

async function deleteFile(file) {
  return storage.writeFile(file, null);
}
async function appendJsonl(file, line) {
  return storage.appendFile(file, JSON.stringify(line) + '\n');
}

async function readJsonl(file, { onError, validate, validateUtf8 = false } = {}) {
  try {
    const bytes = await fsp.readFile(file);
    const values = [];
    let start = 0;
    let lineNumber = 1;
    while (start < bytes.length) {
      const newline = bytes.indexOf(0x0a, start);
      const end = newline < 0 ? bytes.length : newline;
      const rawLine = bytes.subarray(start, end);
      const currentLine = lineNumber;
      start = newline < 0 ? bytes.length : newline + 1;
      lineNumber += 1;
      if (validateUtf8 && !isUtf8(rawLine)) {
        onError?.({ line: currentLine, code: 'invalid_utf8', message: `第 ${currentLine} 行 UTF-8 编码无效` });
        continue;
      }
      const line = rawLine.toString('utf8');
      if (!line.trim()) continue;
      let value;
      try { value = JSON.parse(line); }
      catch { onError?.({ line: currentLine, code: 'invalid_jsonl', message: `第 ${currentLine} 行 JSON 无法解析` }); continue; }
      const error = validate?.(value);
      if (error) { onError?.({ line: currentLine, code: 'invalid_record', message: `第 ${currentLine} 行：${error}` }); continue; }
      if (value) values.push(value);
    }
    return values;
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  readJson,
  writeJson,
  listJsonFiles,
  readAllJson,
  deleteFile,
  appendJsonl,
  readJsonl,
  pathExists,
};
