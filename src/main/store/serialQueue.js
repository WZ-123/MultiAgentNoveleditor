'use strict';

// Each owner creates its own in-process queue. A failed operation rejects its
// caller while allowing the next operation to run.
function createSerialQueue() {
  let tail = Promise.resolve();
  return {
    run(operation) {
      const result = tail.then(operation);
      tail = result.catch(() => {});
      return result;
    },
    settled() {
      return tail;
    },
  };
}

module.exports = { createSerialQueue };
