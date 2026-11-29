'use strict';

// Return the post-overflow target, or null when enforcement must not delete.
function getQuotaTarget(maxBytes, totalBytes) {
  if (!maxBytes || maxBytes <= 0 || totalBytes <= maxBytes) return null;
  return Math.floor(maxBytes * 0.9);
}

module.exports = { getQuotaTarget };
