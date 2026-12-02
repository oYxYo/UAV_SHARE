'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uav-purge-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const {
  recordInspectTask,
  listInspectTasks,
  removeInspectTasksForUavKey,
  uavKey,
} = require('../features/inspection/inspectTaskStore');
const { recordFlightLogEvent, queryFlightLogEvents, removeFlightLogForUavKey } = require('../features/flight-log/flightLogStore');
const {
  recordTaskVideoReady,
  getTaskVideo,
  removeTaskVideosForUavKey,
} = require('../features/video/videoTaskStore');

test('removeInspectTasksForUavKey clears only that uav', () => {
  const a = uavKey('10.0.0.1', '1');
  const b = uavKey('10.0.0.2', '2');
  recordInspectTask(a, {
    inspectTaskId: 'TASK_INSPECT_A',
    scene_name: 's1',
    status: 'succeeded',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  recordInspectTask(b, {
    inspectTaskId: 'TASK_INSPECT_B',
    scene_name: 's2',
    status: 'succeeded',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const cleaned = removeInspectTasksForUavKey(a);
  assert.equal(cleaned.removed, 1);
  assert.equal(listInspectTasks(a, 10).length, 0);
  assert.equal(listInspectTasks(b, 10).length, 1);
});

test('removeFlightLogForUavKey deletes jsonl', () => {
  const key = '10.0.0.3:3';
  recordFlightLogEvent({
    uavKey: key,
    type: 'cmd_sent',
    ts: '2026-01-01T00:00:00.000Z',
    taskId: 'TASK_X',
    payload: {},
  });
  assert.ok(queryFlightLogEvents({ uavKey: key, limit: 10 }).length >= 1);
  const cleaned = removeFlightLogForUavKey(key);
  assert.equal(cleaned.removed, true);
  assert.equal(queryFlightLogEvents({ uavKey: key, limit: 10 }).length, 0);
  const fp = path.join(
    runtimeDir,
    'data',
    'flight-log',
    `${Buffer.from(key, 'utf8').toString('base64url')}.jsonl`,
  );
  assert.equal(fs.existsSync(fp), false);
});

test('removeTaskVideosForUavKey clears index', () => {
  const key = uavKey('10.0.0.4', '4');
  recordTaskVideoReady(key, {
    taskId: 'TASK_INSPECT_V',
    URL: 'ws://x',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.ok(getTaskVideo(key, 'TASK_INSPECT_V'));
  const cleaned = removeTaskVideosForUavKey(key);
  assert.equal(cleaned.removed, 1);
  assert.equal(getTaskVideo(key, 'TASK_INSPECT_V'), null);
});
