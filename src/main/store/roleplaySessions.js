'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {paths} = require('./paths');
const {readJson} = require('./jsonStore');
const {rawAtomicWriteFile} = require('./atomicFile');
const {assertContainedFile} = require('./entityIdentity');
const transactions = require('./projectTransactions');

const directory = () => path.join(paths().root, 'roleplay-sessions');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const file = id => path.join(directory(), digest(String(id)) + '.json');
const format = 'roleplay-checkpoint-1';

function roundProgress(session) {
  const pending = session.rounds?.at(-1);
  return {
    currentRound: pending?.number === session.round + 1 ? pending.number : session.round,
    pendingResponses: pending?.resolved ? 0 : Object.keys(pending?.proposals || {}).length
  };
}

function progress(session) {
  return {
    status: session.status,
    phase: session.phase,
    round: session.round,
    ...roundProgress(session),
    children: (session.theatres || []).filter(t => t.session).map(t => ({
      id: t.id, status: t.session.status, phase: t.session.phase, round: t.session.round,
      ...roundProgress(t.session)
    }))
  };
}

// Publish a small manifest after all immutable parts are durable. The previous
// manifest remains readable throughout a partial write or a process restart.
function pack(session) {
  const parts = new Map();
  function part(json) {
    const hash = digest(json);
    parts.set(hash, json);
    return hash;
  }
  const small = {}, fields = {};
  for (const [key, value] of Object.entries(session)) {
    const json = JSON.stringify(value);
    if (json === undefined) continue;
    if (json.length < 8192) small[key] = value;
    else if (Array.isArray(value) && value.length > 32) {
      const pages = [];
      for (let i = 0; i < value.length; i += 32) pages.push(part(JSON.stringify(value.slice(i, i + 32))));
      fields[key] = pages;
    } else fields[key] = part(json);
  }
  return {parts, head: {
    format, revision: session.revision, generation: session.generation,
    progress: progress(session), record: part(JSON.stringify(small)), fields
  }};
}

async function readHead(id) {
  const target = file(id);
  await assertContainedFile(directory(), target);
  return readJson(target, null);
}

async function getProgress(id) {
  const head = await readHead(id);
  if (!head) return null;
  return head.format === format ? head.progress : progress(head);
}

async function get(id) {
  return transactions.exclusive(directory(), async () => {
    const head = await readHead(id);
    if (!head || head.format !== format) return head;
    const readPart = async hash => {
      if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error('roleplay_checkpoint_invalid');
      const target = path.join(file(id) + '.parts', hash);
      await assertContainedFile(directory(), target);
      const data = await fs.readFile(target);
      if (digest(data) !== hash) throw new Error('roleplay_checkpoint_corrupt');
      return JSON.parse(data);
    };
    const session = await readPart(head.record);
    for (const [key, ref] of Object.entries(head.fields)) {
      if (Array.isArray(ref)) {
        const rows = [];
        for (const page of ref) rows.push(...await readPart(page));
        session[key] = rows;
      } else session[key] = await readPart(ref);
    }
    return session;
  });
}

async function save(session, {expectedRevision, expectedGeneration, assertCurrent} = {}) {
  return transactions.exclusive(directory(), async () => {
    const id = session.id, target = file(id), partsDir = target + '.parts';
    const prior = await readHead(id);
    assertCurrent?.();
    if (expectedRevision != null && (!prior || prior.revision !== expectedRevision || prior.generation !== expectedGeneration)) throw new Error('roleplay_stale_generation');
    if (prior && (prior.generation > session.generation || prior.revision > session.revision)) throw new Error('roleplay_stale_generation');
    const {head, parts} = pack(session);
    await assertContainedFile(directory(), partsDir);
    await fs.mkdir(partsDir, {recursive: true, mode: 0o700});
    const existing = new Set(await fs.readdir(partsDir));
    for (const [hash, data] of parts) {
      if (!existing.has(hash)) await rawAtomicWriteFile(path.join(partsDir, hash), data);
    }
    assertCurrent?.();
    await rawAtomicWriteFile(target, JSON.stringify(head));
    // Readers hold the same cross-process lease. Also collect leftovers from
    // interrupted saves, but never remove anything named by the published head.
    for (const hash of existing) {
      if (/^[a-f0-9]{64}$/u.test(hash) && !parts.has(hash)) await fs.unlink(path.join(partsDir, hash));
    }
  });
}

module.exports = {get, getProgress, roundProgress, save, directory};
