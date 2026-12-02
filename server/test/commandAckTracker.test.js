const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommandAckTracker } = require('../features/uav/commandAckTracker');

function createClock() {
  let nextId = 1;
  const timers = new Map();

  return {
    timers,
    setTimer(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    runAll() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

function createTracker(clock, onTimeout = () => {}) {
  return createCommandAckTracker({
    timeoutMs: 25,
    onTimeout,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    now: () => '2026-07-30T05:00:00.000Z',
  });
}

test('schedule registers an ACK timeout', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));

  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });

  assert.equal(clock.timers.size, 1);
  assert.equal([...clock.timers.values()][0].delay, 25);
  assert.deepEqual(timeouts, []);
});

test('scheduling the same composite key replaces its old timer', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));

  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'old' });
  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });
  clock.runAll();

  assert.equal(clock.timers.size, 0);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].taskKind, 'mapping');
});

test('clear cancels a pending ACK timeout', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));

  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });
  tracker.clear('uav-1', 'cmd_mapping', 'task-1');
  clock.runAll();

  assert.equal(clock.timers.size, 0);
  assert.deepEqual(timeouts, []);
});

test('timeout removes the pending entry and invokes onTimeout', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));
  const command = { key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_inspect', taskKind: 'inspect' };

  tracker.schedule(command);
  clock.runAll();
  tracker.clear(command.key, command.cmdType, command.taskId);

  assert.deepEqual(timeouts, [{
    ...command,
    ts: '2026-07-30T05:00:00.000Z',
  }]);
  assert.equal(clock.timers.size, 0);
});

test('dispose and reset cancel all pending timers', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));

  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });
  tracker.dispose();
  tracker.schedule({ key: 'uav-2', taskId: 'task-2', cmdType: 'cmd_inspect', taskKind: 'inspect' });
  tracker.reset();
  clock.runAll();

  assert.equal(clock.timers.size, 0);
  assert.deepEqual(timeouts, []);
});

test('different composite keys remain isolated', () => {
  const clock = createClock();
  const timeouts = [];
  const tracker = createTracker(clock, (pending) => timeouts.push(pending));

  tracker.schedule({ key: 'uav-1', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });
  tracker.schedule({ key: 'uav-2', taskId: 'task-1', cmdType: 'cmd_mapping', taskKind: 'mapping' });
  tracker.clear('uav-1', 'cmd_mapping', 'task-1');
  clock.runAll();

  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].key, 'uav-2');
});
