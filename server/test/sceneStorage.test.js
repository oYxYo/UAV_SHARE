const assert = require('assert/strict');
const path = require('path');
const { test } = require('node:test');
  const {
  sanitizeSceneKey,
  resolveTaskVideoOutput,
  sceneDir,
  sceneInspectTaskDir,
  sceneInspectPointcloudDir,
  sceneInspectPointcloudIndexPath,
  sceneMappingPointcloudDir,
  sceneMappingIndexPath,
  scenePreviewDir,
  sceneUavDir,
} = require('../features/scene/sceneStorage');

test('normalizeInspectSceneName strips .pcd suffix without lowercasing', () => {
  const { normalizeInspectSceneName } = require('../features/scene/sceneStorage');
  assert.equal(normalizeInspectSceneName('cube-1.pcd'), 'cube-1');
  assert.equal(normalizeInspectSceneName('场景A.PCD'), '场景A');
  assert.equal(normalizeInspectSceneName('cube-1'), 'cube-1');
});

test('sanitizeSceneKey strips .pcd suffix', () => {
  assert.equal(sanitizeSceneKey('cube-1.pcd'), 'cube-1');
  assert.equal(sanitizeSceneKey('CUBE-1.PCD'), 'cube-1');
});

test('resolveTaskVideoOutput uses scene root for mapping video', () => {
  const inspect = resolveTaskVideoOutput('Circle-3', 'TASK_INSPECT_ABC');
  assert.equal(inspect.taskDir, sceneInspectTaskDir('Circle-3', 'TASK_INSPECT_ABC'));
  assert.match(inspect.taskDir, /inspect-result[\\/]TASK_INSPECT_ABC$/);

  const mapping = resolveTaskVideoOutput('Circle-3', 'TASK_MAPPING_XYZ');
  assert.equal(mapping.taskDir, sceneDir('Circle-3'));
  assert.doesNotMatch(mapping.taskDir, /TASK_MAPPING/);
  assert.doesNotMatch(mapping.taskDir, /inspect-result/);
});

test('sceneMappingVideoPath is under scene root', () => {
  const { sceneMappingVideoPath } = require('../features/scene/sceneStorage');
  assert.match(sceneMappingVideoPath('Circle-3'), /scene[\\/]circle-3[\\/]visible\.mp4$/);
});

test('resolveMappingVideoPath returns null when missing', async () => {
  const { resolveMappingVideoPath } = require('../features/scene/sceneStorage');
  const missing = await resolveMappingVideoPath(`__no_such_scene_${Date.now()}`);
  assert.equal(missing, null);
});

test('mapping pointcloud dir lives under preview', () => {
  const chunkDir = sceneMappingPointcloudDir('Circle-3');
  assert.match(chunkDir, /scene[\\/]circle-3[\\/]preview[\\/]mapping-pointcloud$/);
  assert.doesNotMatch(chunkDir, /TASK_MAPPING/);

  const indexPath = sceneMappingIndexPath('Circle-3');
  assert.match(indexPath, /scene[\\/]circle-3[\\/]preview[\\/]index\.json$/);

  assert.match(scenePreviewDir('Circle-3'), /scene[\\/]circle-3[\\/]preview$/);
  assert.match(sceneUavDir('Circle-3'), /scene[\\/]circle-3[\\/]uav$/);
});

test('inspect pointcloud chunks live under inspect-result task dir', () => {
  const taskId = 'TASK_INSPECT_ABC';
  const chunkDir = sceneInspectPointcloudDir('Circle-3', taskId);
  assert.match(
    chunkDir,
    /scene[\\/]circle-3[\\/]inspect-result[\\/]TASK_INSPECT_ABC[\\/]pointcloud-chunks$/,
  );
  assert.equal(
    sceneInspectPointcloudIndexPath('Circle-3', taskId),
    path.join(chunkDir, 'index.json'),
  );
});
