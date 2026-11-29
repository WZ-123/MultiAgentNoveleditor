import { publicNativeItem } from './nativeChatItems.mjs';

const PRIVATE_EVENT = /^response\.reasoning_/;
const PRIVATE_METHOD = /^item\/reasoning\//;
const OMITTED = '[private reasoning diagnostic omitted]';

function isId(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function privateEnvelopeKey(node) {
  if (typeof node.type === 'string' && PRIVATE_EVENT.test(node.type)) return 'type';
  if (typeof node.method === 'string' && PRIVATE_METHOD.test(node.method)) return 'method';
  return null;
}

function publicEnvelope(node, key) {
  const projected = { [key]: node[key] };
  for (const field of ['id', 'item_id']) if (isId(node[field])) projected[field] = node[field];
  if (key === 'method' && node.params && isId(node.params.itemId)) projected.itemId = node.params.itemId;
  return projected;
}

function project(value) {
  let changed = false;
  const text = JSON.stringify(value, (_key, node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const envelopeKey = privateEnvelopeKey(node);
    if (envelopeKey) {
      changed = true;
      return publicEnvelope(node, envelopeKey);
    }
    const projected = publicNativeItem(node);
    if (projected !== node) changed = true;
    return projected;
  });
  return { changed, text };
}

function nativeJsonStart(text) {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char !== '{' && char !== '[') continue;
    const rest = text.slice(index + 1).trimStart();
    const next = rest[0];
    if (!next) return index;
    if (char === '{') {
      if (next === '"' || next === '}') return index;
      continue;
    }
    if ('"{['.includes(next) || next === ']' || next === '-' || (next >= '0' && next <= '9')) return index;
    if (/^(?:true|false|null)(?=$|[\s,\]])/.test(rest)) return index;
  }
  return -1;
}

function publicDiagnosticJsonText(value) {
  const start = nativeJsonStart(value);
  if (start < 0) return value;
  const prefix = value.slice(0, start);
  try {
    const projected = project(JSON.parse(value.slice(start)));
    return projected.changed ? prefix + (projected.text ?? OMITTED) : value;
  } catch {
    return prefix + OMITTED;
  }
}

function publicDiagnosticStackText(value) {
  const firstFrame = /(?:\r\n|\n|\r)(?=[ \t]*at )/.exec(value);
  if (!firstFrame) return publicDiagnosticJsonText(value);

  const separator = firstFrame[0];
  const message = value.slice(0, firstFrame.index);
  const parts = value.slice(firstFrame.index + separator.length).split(/(\r\n|\n|\r)/);
  for (let index = 0; index < parts.length; index += 2) {
    if (!/^[ \t]*at /.test(parts[index])) {
      if (index === parts.length - 1 && parts[index] === '') continue;
      return publicDiagnosticJsonText(value);
    }
    parts[index] = publicDiagnosticJsonText(parts[index]);
  }
  return publicDiagnosticJsonText(message) + separator + parts.join('');
}

export function publicDiagnosticText(value) {
  if (value instanceof Error) return publicDiagnosticText(value.stack || value.message || value.name || 'Error');
  if (typeof value !== 'string') {
    if (typeof value === 'function') return OMITTED;
    if (!value || typeof value !== 'object') return String(value);
    try { return project(value).text ?? OMITTED; } catch { return OMITTED; }
  }
  return publicDiagnosticStackText(value);
}
