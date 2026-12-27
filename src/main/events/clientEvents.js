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

const sectionByResource = new Map([
  ['character', 'characters'], ['character-memory', 'characters'], ['asset', 'assets'],
  ['world', 'world'], ['timeline', 'timeline'], ['outline', 'outline'], ['style', 'style'],
]);
const dataSections = new Set(sectionByResource.values());

function emitDataChanged(novelId, sections, draftId) {
  if (typeof novelId !== 'string' || !novelId) return;
  const changed = [...new Set(sections.filter(section => dataSections.has(section)))];
  if (!changed.length) return;
  const payload = { novelId, sections: changed };
  if (typeof draftId === 'string' && draftId) payload.draftId = draftId;
  emit('mana:novel:dataChanged', payload, true);
}

function emitCommittedResources(novelId, resources) {
  if (!Array.isArray(resources) || !resources.length) return;
  const sections = [];
  for (const resource of resources) {
    const ref = resource?.resourceRef;
    if (typeof ref !== 'string') continue;
    if (ref.startsWith('chapter:')) {
      emit('mana:chapter:changed', {
        novelId, name: ref.slice('chapter:'.length),
        action: resource.mode === 'delete' ? 'delete' : 'update',
      }, true);
    } else if (resource.changed !== false) {
      sections.push(sectionByResource.get(ref.split(':', 1)[0]));
    }
  }
  emitDataChanged(novelId, sections);
}

function emitCodexEvent(payload) {
  emit('mana:codex:event', payload, true);
  emitCommittedResources(payload.novelId, payload.committedResources);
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

module.exports = { emit, emitDataChanged, emitCommittedResources, emitCodexEvent, emitModelConfigChanged, subscribe, progressReporter };
