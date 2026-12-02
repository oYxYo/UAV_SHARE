const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-meta-reconcile-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const {
  readSceneMeta,
  reconcileSceneMetaAvailability,
  sceneUavPcdPath,
  writeSceneMeta,
} = require('../features/scene/sceneStorage');

test('reconcileSceneMetaAvailability clears mission when uav pcd is missing', async () => {
  const sceneKey = 'cube-1';
  await writeSceneMeta(sceneKey, {
    mission: {
      available: true,
      origin: 'uav_wired_sync',
      pcdPath: 'uav/cube-1.pcd',
      pcdSha256: 'abc',
      pcdSize: 123,
    },
    preview: {
      available: true,
      origin: 'ws_mapping',
      pcdPath: 'preview/cube-1.pcd',
    },
  });

  const previewDir = path.join(runtimeDir, 'scene', sceneKey, 'preview');
  await fsp.mkdir(previewDir, { recursive: true });
  await fsp.writeFile(path.join(previewDir, 'cube-1.pcd'), 'preview-data');

  const changed = await reconcileSceneMetaAvailability(sceneKey);
  assert.equal(changed, true);

  const meta = await readSceneMeta(sceneKey);
  assert.equal(meta.mission.available, false);
  assert.equal(meta.mission.pcdSha256, 'abc');
  assert.equal(meta.preview.available, true);
  assert.equal(fs.existsSync(sceneUavPcdPath(sceneKey)), false);
});

test('reconcileSceneMetaAvailability clears preview when preview data is missing', async () => {
  const sceneKey = 'cube-2';
  await writeSceneMeta(sceneKey, {
    mission: { available: false },
    preview: { available: true, origin: 'ws_mapping', pcdPath: 'preview/cube-2.pcd' },
  });

  const changed = await reconcileSceneMetaAvailability(sceneKey);
  assert.equal(changed, true);
  const meta = await readSceneMeta(sceneKey);
  assert.equal(meta.preview.available, false);
});
