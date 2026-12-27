'use strict';

// Both UI flows use the real provider selection with a simulated native process.
function chatTreeRoute(fingerprint) {
  return {
    fingerprint,
    connection: { kind: 'api', baseUrl: 'https://example.invalid' },
    model: { id: 'fixture', verification: { tools: 'failed' } },
  };
}

module.exports = { chatTreeRoute };
