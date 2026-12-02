'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-merged-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { sanitizeSceneKey } = require('../features/scene/sceneStorage');
const store = require('../features/inspection/inspectTaskStore');

test('updateInspectTaskResult is reflected in listInspectTasks', () => {
  const key = store.uavKey('10.0.0.1', '8080');
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_ONE',
    scene_name: 'cube-1',
    status: 'sent',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  store.updateInspectTaskResult(key, 'TASK_INSPECT_ONE', 'success', '2026-01-01T01:00:00.000Z');

  const listed = store.listInspectTasks(key, 10);
  assert.equal(listed[0].scene_name, 'cube-1');
  assert.equal(listed[0].resultProcess, 'success');
  assert.equal(listed[0].resultTimestamp, '2026-01-01T01:00:00.000Z');
  assert.equal(listed[0].status, 'succeeded');
});

test('removeInspectTasksForSceneKey drops matching history and results', () => {
  const key = store.uavKey('10.0.0.2', '8080');
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_KEEP',
    scene_name: 'other-scene',
    status: 'succeeded',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_DROP',
    scene_name: 'Drop-Scene.pcd',
    status: 'succeeded',
    createdAt: '2026-01-02T00:00:00.000Z',
  });
  store.updateInspectTaskResult(key, 'TASK_INSPECT_DROP', 'success', '2026-01-02T01:00:00.000Z');

  const cleaned = store.removeInspectTasksForSceneKey('drop-scene', sanitizeSceneKey);
  assert.equal(cleaned.removed, 1);
  assert.deepEqual(cleaned.taskIds, ['TASK_INSPECT_DROP']);

  assert.equal(store.listInspectTasks(key, 50).length, 1);
});

test('rehydrate merges inspect_result lines without dropping scene_name', async () => {
  const key = store.uavKey('10.0.0.9', '8080');
  const dir = path.join(runtimeDir, 'data', 'inspect-tasks');
  await fsp.mkdir(dir, { recursive: true });
  const fp = path.join(dir, `${Buffer.from(key, 'utf8').toString('base64url')}.jsonl`);
  await fsp.writeFile(
    fp,
    [
      JSON.stringify({
        type: 'inspect_task',
        key,
        inspectTaskId: 'TASK_INSPECT_MERGE',
        scene_name: 'merge-scene',
        status: 'sent',
        createdAt: '2026-02-01T00:00:00.000Z',
      }),
      JSON.stringify({
        type: 'inspect_result',
        key,
        inspectTaskId: 'TASK_INSPECT_MERGE',
        resultProcess: 'failed',
        resultTimestamp: '2026-02-01T02:00:00.000Z',
        status: 'failed',
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  store.rehydrateInspectTaskStoreFromDisk();
  const listed = store.listInspectTasks(key, 10);
  const row = listed.find((t) => t.inspectTaskId === 'TASK_INSPECT_MERGE');
  assert.ok(row);
  assert.equal(row.scene_name, 'merge-scene');
  assert.equal(row.resultProcess, 'failed');
  assert.equal(row.status, 'failed');
});

test('findInFlightInspectTasksForRouteAsset matches unfinished inspect tasks by route file name', () => {
  const key = store.uavKey('10.0.0.3', '8080');
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_ACTIVE',
    scene_name: 'mock2',
    route_name: 'mock2_route.json',
    status: 'active',
    createdAt: '2026-03-01T00:00:00.000Z',
  });
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_DONE',
    scene_name: 'mock2',
    route_name: 'mock2_route.json',
    status: 'succeeded',
    createdAt: '2026-03-01T01:00:00.000Z',
  });
  store.recordInspectTask(key, {
    inspectTaskId: 'TASK_INSPECT_OTHER',
    scene_name: 'mock2',
    route_name: 'other_route.json',
    status: 'sent',
    createdAt: '2026-03-01T02:00:00.000Z',
  });

  const asset = { kind: 'route', name: 'mock2_route.json', storedName: 'mock2/routes/mock2_route.json' };
  const blocking = store.findInFlightInspectTasksForRouteAsset(asset);
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].inspectTaskId, 'TASK_INSPECT_ACTIVE');
  assert.equal(blocking[0].status, 'active');
});
