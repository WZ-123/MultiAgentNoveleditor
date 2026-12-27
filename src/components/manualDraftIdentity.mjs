// Draft identity is also needed on non-secure LAN HTTP pages.
function randomId(crypto = globalThis.crypto) {
  return crypto?.randomUUID?.() || `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

// The page outlives individual tabs and may receive its own notifications
// before or after the save receipt, including on LAN reconnect.
const pagePrefix = randomId() + ':';

export function createDraftId(crypto) {
  return pagePrefix + randomId(crypto);
}

export function isLocalDraft(id) {
  return typeof id === 'string' && id.startsWith(pagePrefix);
}
