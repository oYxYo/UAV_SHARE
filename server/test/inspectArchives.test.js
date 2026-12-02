'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-archive-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const {
  ensureDir,
  sceneInspectTaskDir,
  listInspectArchives,
  deleteInspectArchive,
  deleteSceneInspectArchives,
  pathExists,
} = require('../features/scene/sceneStorage');

test('listInspectArchives scans scene inspect-result dirs', async () => {
  const sceneKey = 'arch-scene';
  const taskId = 'TASK_INSPECT_ARCH1';
  const dir = sceneInspectTaskDir(sceneKey, taskId);
  await ensureDir(dir);
  await fsp.writeFile(
    path.join(dir, '任务详情.json'),
    JSON.stringify({
      scene_name: 'arch-scene',
      route_name: 'r1',
      status: 'succeeded',
      createdAt: '2026-04-01T00:00:00.000Z',
      pointcloud: '点云.pcd',
      video: '视频.mp4',
    }),
    'utf8',
  );
  await fsp.writeFile(path.join(dir, '点云.pcd'), 'pcd', 'utf8');

  const list = await listInspectArchives();
  const row = list.find((x) => x.inspectTaskId === taskId);
  assert.ok(row);
  assert.equal(row.sceneKey, sceneKey);
  assert.equal(row.hasPcd, true);
  assert.equal(row.hasVideo, false);
});

test('deleteInspectArchive removes task dir only', async () => {
  const sceneKey = 'arch-del';
  const taskId = 'TASK_INSPECT_DEL1';
  const dir = sceneInspectTaskDir(sceneKey, taskId);
  await ensureDir(dir);
  await fsp.writeFile(path.join(dir, '点云.pcd'), 'x', 'utf8');
  await deleteInspectArchive(sceneKey, taskId);
  assert.equal(await pathExists(dir), false);
});

test('deleteSceneInspectArchives removes inspect-result root', async () => {
  const sceneKey = 'arch-clear';
  const dir = sceneInspectTaskDir(sceneKey, 'TASK_INSPECT_C1');
  await ensureDir(dir);
  await fsp.writeFile(path.join(dir, '点云.pcd'), 'x', 'utf8');
  const result = await deleteSceneInspectArchives(sceneKey);
  assert.equal(result.mode, 'inspect');
  assert.deepEqual(result.removedTaskIds, ['TASK_INSPECT_C1']);
  assert.equal(await pathExists(path.join(runtimeDir, 'scene', sceneKey, 'inspect-result')), false);
});
