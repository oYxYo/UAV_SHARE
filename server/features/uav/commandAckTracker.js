'use strict';

function commandAckKey(key, cmdType, taskId) {
  return `${String(key)}::${String(cmdType)}::${String(taskId || '')}`;
}

function createCommandAckTracker({
  timeoutMs,
  onTimeout,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = () => new Date().toISOString(),
} = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('timeoutMs must be a positive number');
  }
  if (typeof onTimeout !== 'function') {
    throw new TypeError('onTimeout must be a function');
  }

  const pending = new Map();

  function schedule({ key, taskId, cmdType, taskKind }) {
    const ackKey = commandAckKey(key, cmdType, taskId);
    const previous = pending.get(ackKey);
    if (previous?.timer) clearTimer(previous.timer);

    const entry = { key, taskId, cmdType, taskKind, timer: null };
    entry.timer = setTimer(() => {
      if (pending.get(ackKey) !== entry) return;
      pending.delete(ackKey);
      onTimeout({ key, taskId, cmdType, taskKind, ts: now() });
    }, timeoutMs);
    pending.set(ackKey, entry);
  }

  function clear(key, cmdType, taskId) {
    const ackKey = commandAckKey(key, cmdType, taskId);
    const entry = pending.get(ackKey);
    if (entry?.timer) clearTimer(entry.timer);
    pending.delete(ackKey);
  }

  function reset() {
    for (const entry of pending.values()) {
      if (entry?.timer) clearTimer(entry.timer);
    }
    pending.clear();
  }

  function dispose() {
    reset();
  }

  return {
    schedule,
    clear,
    reset,
    dispose,
  };
}

module.exports = {
  commandAckKey,
  createCommandAckTracker,
};
