'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { paths } = require('../store/paths');

// A new file can have existing, linked parents. Resolve the longest existing
// prefix and retain the suffix that the write would create.
async function resolveRealPath(target) {
  let current = target;
  const tail = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return path.join(real, ...tail.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return target;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

// Only generic file bridges enforce this. Host configuration and credential
// stores still need to read and update these files directly.
async function isProtectedFile(target, realTarget) {
  const { root, secrets } = paths();
  const managed = [path.resolve(secrets), path.resolve(root, 'providers.json')];
  if (managed.includes(target)) return true;
  const resolved = realTarget ?? await resolveRealPath(target);
  if (managed.includes(resolved)) return true;
  for (const file of managed) {
    try {
      if (resolved === await resolveRealPath(file)) return true;
    } catch { /* keep the lexical match for unavailable managed files */ }
  }
  return false;
}

module.exports = { isProtectedFile, resolveRealPath };
