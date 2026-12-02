'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-delete-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const {
  ensureDir,
  sceneDir,
  scenePreviewDir,
  sceneUavDir,
  scenePreviewPcdPath,
  sceneUavPcdPath,
  sceneRefinedPcdPath,
  sceneMetadatasDir,
  sceneMappingPointcloudDir,
  sceneMappingVideoPath,
  sceneRouteDir,
  writeSceneMeta,
  readSceneMeta,
  deleteSceneByMode,
  pathExists,
  fileHasContent,
} = require('../features/scene/sceneStorage');
const { removeManifestAssetsForSceneKey, loadManifest, registerRouteInManifest } = require('../features/library/libraryRoutes');

const MINIMAL_PCD = `VERSION .7
FIELDS x y z
SIZE 4 4 4
TYPE F F F
COUNT 1 1 1
WIDTH 1
HEIGHT 1
VIEWPOINT 0 0 0 1 0 0 0
POINTS 1
DATA ascii
0 0 0
`;

async function seedFullScene(key) {
  await ensureDir(scenePreviewDir(key));
  await ensureDir(sceneUavDir(key));
  await ensureDir(sceneMappingPointcloudDir(key));
  await ensureDir(sceneRouteDir(key));
  await fsp.writeFile(scenePreviewPcdPath(key), MINIMAL_PCD, 'utf8');
  await fsp.writeFile(path.join(sceneMappingPointcloudDir(key), 'chunk-0.pcd'), MINIMAL_PCD, 'utf8');
  await fsp.writeFile(sceneUavPcdPath(key), MINIMAL_PCD, 'utf8');
  await fsp.writeFile(sceneMappingVideoPath(key), 'fake-mp4', 'utf8');
  const routePath = path.join(sceneRouteDir(key), 'route-a.json');
  await fsp.writeFile(
    routePath,
    JSON.stringify({
      scene: { sceneKey: key },
      waypoints: [{ x: 0, y: 0, z: 1, yaw: 0 }],
    }),
    'utf8',
  );
  await writeSceneMeta(key, {
    displayName: `${key}.pcd`,
    preview: {
      available: true,
      origin: 'ws_mapping',
      updatedAt: new Date().toISOString(),
      pcdPath: `preview/${key}.pcd`,
    },
    mission: {
      available: true,
      origin: 'uav_wired_sync',
      syncedAt: new Date().toISOString(),
      pcdPath: `uav/${key}.pcd`,
    },
  });
  return routePath;
}

test('delete preview removes preview/ dir but keeps root video and mission pcd', async () => {
  const key = 'del-preview';
  await seedFullScene(key);

  const result = await deleteSceneByMode(key, 'preview');
  assert.equal(result.mode, 'preview');
  assert.equal(await pathExists(scenePreviewDir(key)), false);
  assert.equal(await fileHasContent(sceneMappingVideoPath(key)), true);
  assert.equal(await fileHasContent(sceneUavPcdPath(key)), true);

  const meta = await readSceneMeta(key);
  assert.equal(meta.preview.available, false);
  assert.equal(meta.mission.available, true);
});

test('delete mission clears uav/ but keeps preview and video', async () => {
  const key = 'del-mission';
  await seedFullScene(key);

  const result = await deleteSceneByMode(key, 'mission');
  assert.equal(result.mode, 'mission');
  assert.equal(await fileHasContent(sceneUavPcdPath(key)), false);
  assert.equal(await fileHasContent(scenePreviewPcdPath(key)), true);
  assert.equal(await fileHasContent(sceneMappingVideoPath(key)), true);

  const meta = await readSceneMeta(key);
  assert.equal(meta.mission.available, false);
  assert.equal(meta.preview.available, true);
});

test('delete refined removes refined/ and keeps mission pcd and metadatas', async () => {
  const key = 'del-refined';
  await seedFullScene(key);
  await ensureDir(path.dirname(sceneRefinedPcdPath(key)));
  await fsp.writeFile(sceneRefinedPcdPath(key), MINIMAL_PCD, 'utf8');
  await ensureDir(sceneMetadatasDir(key));
  await fsp.writeFile(path.join(sceneMetadatasDir(key), 'metadata.csv'), 'timestamp\n', 'utf8');

  const result = await deleteSceneByMode(key, 'refined');
  assert.equal(result.mode, 'refined');
  assert.equal(result.summary.refined.available, false);
  assert.equal(await pathExists(path.dirname(sceneRefinedPcdPath(key))), false);
  assert.equal(await fileHasContent(sceneUavPcdPath(key)), true);
  assert.equal(await fileHasContent(path.join(sceneMetadatasDir(key), 'metadata.csv')), true);
  assert.equal(result.summary.metadatas.available, true);
});

test('delete metadatas removes the observation folder and keeps point clouds', async () => {
  const key = 'del-metadatas';
  await seedFullScene(key);
  await ensureDir(path.dirname(sceneRefinedPcdPath(key)));
  await fsp.writeFile(sceneRefinedPcdPath(key), MINIMAL_PCD, 'utf8');
  await ensureDir(sceneMetadatasDir(key));
  await fsp.writeFile(path.join(sceneMetadatasDir(key), 'metadata.csv'), 'timestamp\n', 'utf8');

  const result = await deleteSceneByMode(key, 'metadatas');
  assert.equal(result.mode, 'metadatas');
  assert.equal(result.summary.metadatas.available, false);
  assert.equal(await pathExists(sceneMetadatasDir(key)), false);
  assert.equal(await fileHasContent(sceneRefinedPcdPath(key)), true);
  assert.equal(await fileHasContent(sceneUavPcdPath(key)), true);
});

test('delete mission keeps an existing refined point cloud', async () => {
  const key = 'del-mission-keeps-refined';
  await seedFullScene(key);
  await ensureDir(path.dirname(sceneRefinedPcdPath(key)));
  await fsp.writeFile(sceneRefinedPcdPath(key), MINIMAL_PCD, 'utf8');

  const result = await deleteSceneByMode(key, 'mission');
  assert.equal(result.summary.mission.available, false);
  assert.equal(result.summary.refined.available, true);
  assert.equal(await fileHasContent(sceneRefinedPcdPath(key)), true);
});

test('delete all removes scene directory and manifest route entries', async () => {
  const key = 'del-all';
  const routePath = await seedFullScene(key);
  await registerRouteInManifest({
    sceneKey: key,
    fileName: 'route-a.json',
    filePath: routePath,
    source: 'test',
  });

  const before = await loadManifest();
  assert.ok(before.assets.some((a) => a.sceneKey === key));
  assert.equal(await pathExists(routePath), true);
  assert.equal(path.basename(routePath), 'route-a.json');

  const result = await deleteSceneByMode(key, 'all');
  assert.equal(result.mode, 'all');
  assert.equal(await pathExists(sceneDir(key)), false);

  const cleaned = await removeManifestAssetsForSceneKey(key);
  assert.ok(cleaned.removed >= 1);
  const after = await loadManifest();
  assert.equal(after.assets.some((a) => a.sceneKey === key), false);
});

test('invalid mode throws', async () => {
  await assert.rejects(() => deleteSceneByMode('any', 'nope'), /invalid_delete_mode/);
});
