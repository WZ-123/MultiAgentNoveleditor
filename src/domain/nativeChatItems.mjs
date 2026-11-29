import { cloneJson } from './json.mjs';

const HIDDEN_TOOL_ITEM_TYPES = new Set(['userMessage', 'agentMessage', 'reasoning']);

const NATIVE_REASONING_LIFECYCLE_STATES = new Set([
  'inProgress', 'in_progress', 'running', 'completed', 'failed',
  'interrupted', 'cancelled', 'pending', 'started', 'declined',
]);

export function publicNativeItem(item) {
  if (!item || item.type !== 'reasoning') return item;
  const projected = { type: 'reasoning' };
  if (typeof item.id === 'string' || (typeof item.id === 'number' && Number.isFinite(item.id))) projected.id = item.id;
  if (typeof item.state === 'string' && NATIVE_REASONING_LIFECYCLE_STATES.has(item.state)) projected.state = item.state;
  if (typeof item.status === 'string' && NATIVE_REASONING_LIFECYCLE_STATES.has(item.status)) projected.status = item.status;
  if (typeof item.charCount === 'number' && Number.isFinite(item.charCount)) projected.charCount = item.charCount;
  return projected;
}

export function publicRunRecord(record) {
  const snapshot = cloneJson(record || null);
  if (snapshot && Array.isArray(snapshot.items)) snapshot.items = snapshot.items.map(publicNativeItem);
  return snapshot;
}

export function isVisibleToolItem(item) {
  return Boolean(item && typeof item === 'object' && !Array.isArray(item) && !HIDDEN_TOOL_ITEM_TYPES.has(item.type));
}

function projectMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map(message => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || !Array.isArray(message.toolCalls)) return message;
    return { ...message, toolCalls: message.toolCalls.map(publicNativeItem) };
  });
}

export function publicChatThread(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Array.isArray(value.messages) && !Array.isArray(value.branch)) return value;
  const projected = { ...value };
  if (Array.isArray(value.messages)) projected.messages = projectMessages(value.messages);
  if (Array.isArray(value.branch)) projected.branch = projectMessages(value.branch);
  return projected;
}
