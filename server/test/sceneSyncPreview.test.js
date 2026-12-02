'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-sync-preview-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { compareFileIfChanged, compareMissionPcdFromSource } = require('../features/scene/sceneSyncFileOps');
const { sha256File, writeSceneMeta, sceneUavPcdPath, ensureDir } = require('../features/scene/sceneStorage');

test('compareFileIfChanged reports added/updated/skipped without writing', async () => {
  const dir = path.join(runtimeDir, 'cmp-file');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.txt');
  const dest = path.join(dir, 'dest.txt');
  await fsp.writeFile(src, 'v1');

  assert.equal((await compareFileIfChanged(src, dest)).action, 'added');
  await fsp.writeFile(dest, 'v0');
  assert.equal((await compareFileIfChanged(src, dest)).action, 'updated');
  await fsp.writeFile(dest, 'v1');
  assert.equal((await compareFileIfChanged(src, dest)).action, 'skipped');
  assert.equal(await fsp.readFile(dest, 'utf8'), 'v1');
});

test('compareMissionPcdFromSource detects update from meta hash', async () => {
  const sceneKey = 'preview-cube';
  const dir = path.join(runtimeDir, 'cmp-pcd');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.pcd');
  await fsp.writeFile(src, 'pcd-v2');
  const dest = sceneUavPcdPath(sceneKey);
  await ensureDir(path.dirname(dest));
  await fsp.writeFile(dest, 'pcd-v1');
  await writeSceneMeta(sceneKey, {
    displayName: 'preview-cube.pcd',
    mission: {
      available: true,
      pcdSha256: await sha256File(dest),
      pcdSize: (await fsp.stat(dest)).size,
    },
  });

  const cmp = await compareMissionPcdFromSource({
    srcPcd: src,
    destPcd: dest,
    prev: await require('../features/scene/sceneStorage').readSceneMeta(sceneKey),
  });
  assert.equal(cmp.action, 'updated');
  assert.equal(await fsp.readFile(dest, 'utf8'), 'pcd-v1');
});
