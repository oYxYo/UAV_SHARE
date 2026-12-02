'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-sync-push-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { ensureDir, sceneUavPcdPath } = require('../features/scene/sceneStorage');
const { compareFileIfChanged, syncFileIfChanged } = require('../features/scene/sceneSyncFileOps');
const { uavNetworkScenePcdPath } = require('../features/scene/sceneSync');

test('uavNetworkScenePcdPath uses scenes/<key>/<key>.pcd', () => {
  assert.equal(
    uavNetworkScenePcdPath('10.6.209.8', 'cube-3'),
    path.join('\\\\10.6.209.8\\uav_data\\scenes', 'cube-3', 'cube-3.pcd'),
  );
});

test('push target: create scene folder then copy local uav pcd', async () => {
  const sceneKey = 'cube-push';
  const localPcd = sceneUavPcdPath(sceneKey);
  await ensureDir(path.dirname(localPcd));
  await fsp.writeFile(localPcd, 'local-pcd-v1');

  const shareSceneDir = path.join(runtimeDir, 'fake-share', 'scenes', sceneKey);
  const destPcd = path.join(shareSceneDir, `${sceneKey}.pcd`);

  assert.equal((await compareFileIfChanged(localPcd, destPcd)).action, 'added');
  assert.equal(fs.existsSync(shareSceneDir), false);

  await ensureDir(path.dirname(destPcd));
  async function copyFile(src, dest) {
    await fsp.copyFile(src, dest);
  }
  assert.equal(await syncFileIfChanged(localPcd, destPcd, copyFile), 'copied');
  assert.ok(fs.existsSync(shareSceneDir));
  assert.equal(await fsp.readFile(destPcd, 'utf8'), 'local-pcd-v1');

  await fsp.writeFile(localPcd, 'local-pcd-v2');
  assert.equal((await compareFileIfChanged(localPcd, destPcd)).action, 'updated');
  assert.equal(await syncFileIfChanged(localPcd, destPcd, copyFile), 'copied');
  assert.equal(await fsp.readFile(destPcd, 'utf8'), 'local-pcd-v2');
  assert.equal((await compareFileIfChanged(localPcd, destPcd)).action, 'skipped');
});
