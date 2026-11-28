'use strict';

const path = require('node:path');
const { paths, generateId } = require('../store/paths');
const { appendJsonl } = require('../store/jsonStore');
const { assertEntityId, assertContainedFile } = require('../store/entityIdentity');

function ensureRunId(runId) {
  return assertEntityId(runId || generateId('run'));
}

function isThinkingEvent(event) {
  const kind = String(event?.kind || '').trim().toLowerCase();
  if (['thinking', 'analysis', 'reasoning'].includes(kind)) return true;
  if (kind !== 'text') return false;
  const data = event?.data;
  if (data?.thinking === true || data?.reasoning === true || data?.internal === true) return true;
  const internalLabels = new Set(['thinking', 'analysis', 'reasoning', 'internal', 'hidden']);
  return [data?.channel, data?.visibility, data?.stream]
    .map((value) => String(value || '').trim().toLowerCase())
    .some((value) => internalLabels.has(value));
}

function thinkingCharCount(data) {
  if (typeof data === 'string') return data.length;
  if (!data || typeof data !== 'object') return 0;
  for (const key of ['thinking', 'delta', 'text', 'reasoning', 'reasoning_content', 'content']) {
    if (typeof data[key] === 'string') return data[key].length;
  }
  return 0;
}

/**
 * Thinking content is runtime-private. Keep only aggregate telemetry at the
 * log boundary so stored events never expose raw model reasoning. The legacy `text + thinking`
 * shape is canonicalized too, preventing old producers from bypassing this
 * boundary or being mistaken for user-visible assistant text.
 */
function normalizeEventForEmission(event) {
  if (!isThinkingEvent(event)) return event;
  return {
    ...event,
    kind: 'thinking',
    data: {
      redacted: true,
      charCount: thinkingCharCount(event.data),
    },
  };
}

async function emit(event) {
  const normalizedEvent = normalizeEventForEmission(event);
  const payload = {
    runId: assertEntityId(normalizedEvent.runId),
    nodeId: normalizedEvent.nodeId || null,
    subagentId: normalizedEvent.subagentId || null,
    kind: normalizedEvent.kind,
    data: normalizedEvent.data ?? null,
    ts: normalizedEvent.ts || Date.now(),
  };
  try {
    const directory = paths().logs;
    const file = path.join(directory, `${payload.runId}.jsonl`);
    await assertContainedFile(directory, file);
    await appendJsonl(file, payload);
  } catch (err) {
    console.error('[eventBus] log write failed', err);
  }
  return payload;
}

module.exports = { emit, ensureRunId };
