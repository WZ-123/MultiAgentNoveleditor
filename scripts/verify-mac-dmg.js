'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function isMountedFilesystem(mountpoint, staging) {
  try {
    // A disk image has a different st_dev from the private directory that
    // contains its mountpoint. This also detects a partially successful
    // attach without listing or inspecting anybody else's mounts.
    return fs.statSync(mountpoint).dev !== fs.statSync(staging).dev;
  } catch {
    return false;
  }
}

function removeEmptyDirectory(directory) {
  try {
    fs.rmdirSync(directory);
  } catch (error) {
    // hdiutil can remove the mountpoint as part of detaching it.
    if (error.code !== 'ENOENT') throw error;
  }
}

async function withMountedDmg(image, verify, runImageTool, cleanupSnapshotAfterAbort) {
  const imagePath = path.resolve(image);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-dmg-mount-'));
  const mountpoint = path.join(staging, 'payload');
  fs.mkdirSync(mountpoint, { mode: 0o700 });
  let attached = false;
  let cleaned = false;
  let verificationError = null;

  const cleanup = () => {
    if (cleaned) return;
    if (!attached && !isMountedFilesystem(mountpoint, staging)) {
      removeEmptyDirectory(mountpoint);
      removeEmptyDirectory(staging);
      cleaned = true;
      return;
    }

    try {
      runImageTool('/usr/bin/hdiutil', ['detach', mountpoint], {
        label: 'macOS DMG detach',
        input: '',
      });
    } catch (ordinaryError) {
      try {
        runImageTool('/usr/bin/hdiutil', ['detach', mountpoint, '-force'], {
          label: 'macOS forced DMG detach',
          input: '',
        });
      } catch (forceError) {
        // The mountpoint may still be a live filesystem. Never remove the
        // staging tree recursively, including when device detection fails.
        throw new AggregateError([ordinaryError, forceError], `cannot detach verified DMG at ${mountpoint}`);
      }
    }
    attached = false;
    if (isMountedFilesystem(mountpoint, staging)) {
      throw new Error(`DMG mountpoint is still mounted after detach: ${mountpoint}`);
    }
    removeEmptyDirectory(mountpoint);
    removeEmptyDirectory(staging);
    cleaned = true;
  };

  const guards = [];
  const removeGuards = () => {
    for (const [event, listener] of guards) process.removeListener(event, listener);
    guards.length = 0;
  };
  const cleanupAfterAbort = () => {
    // Exit listeners cannot perform asynchronous work or usefully throw, and
    // a signal must still be delivered if cleanup or its callback fails.
    try {
      cleanup();
      // Removing the backing snapshot is safe only after our volume is gone.
      cleanupSnapshotAfterAbort?.();
    } catch { /* best effort while aborting the process */ }
  };
  const onSignal = (signal) => {
    cleanupAfterAbort();
    removeGuards();
    try {
      process.kill(process.pid, signal);
    } catch {
      process.exit(128 + os.constants.signals[signal]);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const listener = () => onSignal(signal);
    guards.push([signal, listener]);
    process.once(signal, listener);
  }
  guards.push(['exit', cleanupAfterAbort]);
  process.once('exit', cleanupAfterAbort);
  // SIGKILL cannot be caught or cleaned up; graceful exits and catchable
  // signals above never turn an unverified or mounted image into a receipt.

  try {
    runImageTool('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-stdinpass',
      '-mountpoint',
      mountpoint,
      imagePath,
    ], { label: 'macOS DMG attach', input: '' });
    attached = true;
    return await verify(mountpoint);
  } catch (error) {
    verificationError = error;
    throw error;
  } finally {
    try {
      // Keep the abort guards installed until the volume has been unmounted.
      cleanup();
    } catch (cleanupError) {
      if (verificationError) {
        throw new AggregateError([verificationError, cleanupError], 'DMG verification and cleanup both failed');
      }
      throw cleanupError;
    } finally {
      removeGuards();
    }
  }
}

module.exports = { withMountedDmg };
