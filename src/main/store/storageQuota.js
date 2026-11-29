'use strict';

module.exports = function quotaTarget(usedBytes, maxBytes) {
  if (!['number', 'string'].includes(typeof usedBytes) || !['number', 'string'].includes(typeof maxBytes)) return null;
  const used = Number(usedBytes);
  const limit = Number(maxBytes);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || used <= 0 || limit <= 0 || used <= limit) return null;
  return Math.floor(limit * 0.9);
};
