// Draft identity is also needed on non-secure LAN HTTP pages.
export function createDraftId(crypto = globalThis.crypto) {
  return crypto?.randomUUID?.() || `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
