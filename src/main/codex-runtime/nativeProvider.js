'use strict';

const { getCodexSessionService } = require('./index');

function messageText(messages) {
  return (messages || []).map((message) => {
    const content = Array.isArray(message.content) ? message.content.map((part) => part?.text || '').join('\n') : String(message.content || '');
    return `${message.role || 'user'}:\n${content}`;
  }).join('\n\n');
}

async function createNativeCodexProvider(_routing = {}, defaults = {}) {
  return {
    provider: {
      async sendMessage(request = {}) {
        const result = await getCodexSessionService().runOneShot({
          text: [request.system ? `system:\n${request.system}` : '', messageText(request.messages)].filter(Boolean).join('\n\n'),
          // Import producers return candidates to host review; they never need
          // project tools, child agents or a skill that can suggest file writes.
          readOnly: true,
          purpose: 'import_extraction',
          outputSchema: request.outputSchema,
          inspectResult: request.inspectResult,
          sourceDocuments: request.sourceDocuments,
          maxTurns: request.maxTurns,
          abortSignal: request.abortSignal,
          onActivity: request.onActivity,
        });
        return { content: [{ type: 'text', text: result.text }], stopReason: 'end_turn', model: 'codex-native', usage: {} };
      },
    },
    tier: { type: 'codex-native', model: 'active', extra: {} },
  };
}

module.exports = { createNativeCodexProvider, messageText };
