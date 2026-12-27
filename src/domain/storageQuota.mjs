export const BYTES_PER_MB = 1024 * 1024;

// Check the original type before arithmetic can turn true or [1] into a quota.
function quotaNumber(value) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && value.trim() ? Number(value) : NaN;
}

export function quotaBytesFromMB(value) {
  const bytes = quotaNumber(value) * BYTES_PER_MB;
  return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}

export function quotaMBForInput(value) {
  const mb = quotaNumber(value);
  return Number.isFinite(mb) ? mb : '';
}

export function quotaMBForSave(value) {
  const mb = quotaNumber(value);
  if (!Number.isFinite(mb)) throw new TypeError('存储上限必须是数字');
  return Math.max(10, Math.floor(mb));
}

// Return the post-overflow target, or null when enforcement must not delete.
export function getQuotaTarget(maxBytes, totalBytes) {
  const limit = quotaNumber(maxBytes);
  const used = quotaNumber(totalBytes);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0 || used <= limit) return null;
  return Math.floor(limit * 0.9);
}
