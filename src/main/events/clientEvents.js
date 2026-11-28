'use strict';

const subscribers = new Set();

function emit(channel, payload) {
  if (!channel) return;
  for (const fn of subscribers) {
    try {
      fn({ channel, payload, ts: Date.now() });
    } catch (err) {
      console.error('[clientEvents] subscriber failed', err);
    }
  }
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

module.exports = { emit, subscribe, progressReporter };
