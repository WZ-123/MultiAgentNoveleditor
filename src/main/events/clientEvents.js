'use strict';

const subscribers = new Set();

function emit(channel, payload, reportSendFailure = false) {
  if (!channel) return;
  const ts = Date.now();
  for (const fn of subscribers) {
    try {
      fn({ channel, payload, ts });
    } catch (err) {
      console.error('[clientEvents] subscriber failed', err);
    }
  }

  // A closing renderer must not change the outcome of an already committed operation.
  let windows;
  try {
    windows = require('electron').webContents?.getAllWebContents();
  } catch {
    return; // No Electron transport or the app is shutting down.
  }
  for (const contents of windows || []) {
    try {
      const destroyed = contents.isDestroyed?.();
      if (destroyed) continue;
      try {
        contents.send(channel, payload);
      } catch (error) {
        if (reportSendFailure && destroyed === false && contents.isDestroyed() === false) {
          // An arbitrary exception message may contain the serialized event.
          const code = error?.code;
          console.error('[clientEvents] renderer send failed', channel,
            typeof code === 'string' && /^E[A-Z0-9_]{1,40}$/.test(code) ? code : 'unknown');
        }
      }
    } catch { /* The renderer disappeared during the status check. */ }
  }
}

function emitCodexEvent(payload) {
  emit('mana:codex:event', payload, true);
  for (const resource of payload.committedResources || []) {
    if (!resource.resourceRef.startsWith('chapter:')) continue;
    emit('mana:chapter:changed', {
      novelId: payload.novelId,
      name: resource.resourceRef.slice('chapter:'.length),
      action: resource.mode === 'delete' ? 'delete' : 'update',
    }, true);
  }
}

function emitModelConfigChanged(action) {
  emit('mana:modelConfig:changed', { action, changedAt: Date.now() });
}

function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

// Progress belongs to the invocation. A renderer can disappear while its job continues.
function progressReporter(event, requestId) {
  if (event?.lanRemote) return event.reportProgress;
  const frame = event?.senderFrame;
  if (!frame || typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)) return undefined;
  return (summary) => {
    try { frame.send('mana:task:progress', { requestId, summary }); } catch { /* closed or navigated */ }
  };
}

module.exports = { emit, emitCodexEvent, emitModelConfigChanged, subscribe, progressReporter };
