'use strict';
const { createHash } = require('node:crypto');

function jsonDigest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

module.exports = { jsonDigest };
