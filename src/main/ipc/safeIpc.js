'use strict';

// The desktop preload and LAN transport consume the same value/error envelope.
function safeIpc(handler, logPrefix) {
  return async (event, ...args) => {
    try {
      return { ok: true, value: await handler(event, ...args) };
    } catch (error) {
      if (logPrefix) console.error(logPrefix, error);
      return { ok: false, error: error?.message || String(error) };
    }
  };
}

module.exports = { safeIpc };
