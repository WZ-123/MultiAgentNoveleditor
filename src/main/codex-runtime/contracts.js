'use strict';

const { cloneJson: clone } = require('../../domain/json.mjs');

const crypto = require('node:crypto');

function hash(value) {
  const input = typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(input == null ? 'null' : input).digest('hex');
}
function contractError(message, code = 'codex_protocol_error', details = null) {
  const error = new Error(String(message || code));
  error.code = code;
  if (details != null) error.details = clone(details);
  return error;
}

module.exports = { contractError, hash };
