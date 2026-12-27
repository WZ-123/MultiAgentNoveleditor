'use strict';

// The desktop preload and LAN transport consume the same value/error envelope.
function safeIpc(handler, logPrefix, includeErrorCode = false) {
  return async (event, ...args) => {
    try {
      return { ok: true, value: await handler(event, ...args) };
    } catch (error) {
      if (logPrefix) console.error(logPrefix, error);
      const result = { ok: false, error: error?.message || String(error) };
      if (includeErrorCode) result.errorCode = error?.code || null;
      return result;
    }
  };
}

function safeIpcWithCode(handler, logPrefix) {
  return safeIpc(handler, logPrefix, true);
}

module.exports = { safeIpc, safeIpcWithCode };
