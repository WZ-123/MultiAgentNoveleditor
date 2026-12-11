'use strict';

// Return the post-overflow target, or null when enforcement must not delete.
function getQuotaTarget(maxBytes, totalBytes) {
  if (!['number', 'string'].includes(typeof maxBytes) || !['number', 'string'].includes(typeof totalBytes)) return null;
  const limit = Number(maxBytes);
  const used = Number(totalBytes);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || used <= 0 || limit <= 0 || used <= limit) return null;
  return Math.floor(limit * 0.9);
}

module.exports = { getQuotaTarget };
