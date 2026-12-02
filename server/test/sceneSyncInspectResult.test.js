'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-sync-inspect-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { compareInspectResultsFromUav, syncInspectResultsFromUav } = require('../features/scene/sceneSync');
const {
  compareInspectTaskDirectory,
  syncFileIfChanged,
  syncInspectTaskDirectory,
} = require('../features/scene/sceneSyncFileOps');
const { sceneInspectTaskDir } = require('../features/scene/sceneStorage');

async function copyFile(src, dest) {
  await fsp.copyFile(src, dest);
  return 'copied';
}

test('syncFileIfChanged skips identical files and overwrites when hash differs', async () => {
  const dir = path.join(runtimeDir, 'hash-check');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'a.txt');
  const dest = path.join(dir, 'b.txt');
  await fsp.writeFile(src, 'hello');
  await fsp.writeFile(dest, 'hello');
  assert.equal(await syncFileIfChanged(src, dest, copyFile), 'skipped');

  await fsp.writeFile(src, 'hello-v2');
  assert.equal(await syncFileIfChanged(src, dest, copyFile), 'copied');
  assert.equal(await fsp.readFile(dest, 'utf8'), 'hello-v2');
});

test('syncInspectResultsFromUav copies task folders with hash dedupe', async () => {
  const sceneKey = 'cube-1';
  const taskId = 'TASK_INSPECT_DEMO001';
  const uavScene = path.join(runtimeDir, 'uav-scene', sceneKey);
  const srcTask = path.join(uavScene, 'inspect-result', taskId);
  await fsp.mkdir(srcTask, { recursive: true });
  await fsp.writeFile(path.join(srcTask, '任务详情.json'), '{"taskId":"TASK_INSPECT_DEMO001"}');
  await fsp.writeFile(path.join(srcTask, '点云.pcd'), 'pcd-bytes');

  const destTask = sceneInspectTaskDir(sceneKey, taskId);
  await fsp.mkdir(destTask, { recursive: true });
  await fsp.writeFile(path.join(destTask, '点云.pcd'), 'old-pcd');

  const first = await syncInspectResultsFromUav(uavScene, sceneKey);
  assert.equal(first.tasks, 1);
  assert.equal(first.copied, 2);
  assert.equal(first.skipped, 0);

  const second = await syncInspectResultsFromUav(uavScene, sceneKey);
  assert.equal(second.tasks, 1);
  assert.equal(second.copied, 0);
  assert.equal(second.skipped, 2);
  assert.equal(await fsp.readFile(path.join(destTask, '点云.pcd'), 'utf8'), 'pcd-bytes');
});

test('syncMappingVideoFromUav copies scene-root 视频.mp4 with size dedupe', async () => {
  const { syncMappingVideoFromUav, compareMappingVideoFromUav } = require('../features/scene/sceneSync');
  const { sceneMappingVideoPath } = require('../features/scene/sceneStorage');
  const sceneKey = 'map-video-1';
  const uavScene = path.join(runtimeDir, 'uav-scene', sceneKey);
  await fsp.mkdir(uavScene, { recursive: true });
  const srcVideo = path.join(uavScene, 'visible.mp4');
  await fsp.writeFile(srcVideo, 'video-bytes-v1');

  const cmp = await compareMappingVideoFromUav(uavScene, sceneKey);
  assert.ok(cmp);
  assert.equal(cmp.action, 'added');

  assert.equal(await syncMappingVideoFromUav(uavScene, sceneKey), 'copied');
  const dest = sceneMappingVideoPath(sceneKey);
  assert.equal(await fsp.readFile(dest, 'utf8'), 'video-bytes-v1');

  assert.equal(await syncMappingVideoFromUav(uavScene, sceneKey), 'skipped');
  assert.equal(await compareMappingVideoFromUav(uavScene, sceneKey), null);

  await fsp.writeFile(srcVideo, 'video-bytes-v2-longer');
  const cmp2 = await compareMappingVideoFromUav(uavScene, sceneKey);
  assert.ok(cmp2);
  assert.equal(cmp2.action, 'updated');
  assert.equal(await syncMappingVideoFromUav(uavScene, sceneKey), 'copied');
  assert.equal(await fsp.readFile(dest, 'utf8'), 'video-bytes-v2-longer');

  const srcInfrared = path.join(uavScene, 'infrared.mp4');
  await fsp.writeFile(srcInfrared, 'ir-bytes');
  const irCmp = await compareMappingVideoFromUav(uavScene, sceneKey, 'infrared');
  assert.equal(irCmp.action, 'added');
  assert.equal(irCmp.fileName, 'infrared.mp4');
  assert.equal(await syncMappingVideoFromUav(uavScene, sceneKey, 'infrared'), 'copied');
  assert.equal(await fsp.readFile(sceneMappingVideoPath(sceneKey, 'infrared'), 'utf8'), 'ir-bytes');
  assert.equal(await syncMappingVideoFromUav(uavScene, sceneKey, 'infrared'), 'skipped');
});

test('syncOneSceneFromUav respects mappingVideo selection', async () => {
  const { syncOneSceneFromUav } = require('../features/scene/sceneSync');
  const { sceneMappingVideoPath, sceneUavPcdPath, ensureDir } = require('../features/scene/sceneStorage');
  const sceneKey = 'map-video-select';
  const uavScene = path.join(runtimeDir, 'uav-scene-select', sceneKey);
  await fsp.mkdir(uavScene, { recursive: true });
  await fsp.writeFile(path.join(uavScene, `${sceneKey}.pcd`), 'pcd-v1');
  await fsp.writeFile(path.join(uavScene, 'visible.mp4'), 'only-video');

  const destPcd = sceneUavPcdPath(sceneKey);
  await ensureDir(path.dirname(destPcd));
  await fsp.writeFile(destPcd, 'pcd-local');

  const videoOnly = await syncOneSceneFromUav({
    ip: '10.0.0.1',
    port: '8071',
    uavId: 'u1',
    sceneKey,
    sceneFolderPath: uavScene,
    syncSessionId: 'sess-1',
    selection: {
      includePcd: false,
      includeMappingVideo: true,
      routeNames: [],
      inspectRelPaths: [],
    },
  });
  assert.equal(videoOnly.ok, true);
  assert.equal(videoOnly.mappingVideoAction, 'copied');
  assert.equal(videoOnly.action, 'updated');
  assert.equal(await fsp.readFile(destPcd, 'utf8'), 'pcd-local');
  assert.equal(await fsp.readFile(sceneMappingVideoPath(sceneKey), 'utf8'), 'only-video');

  const noVideo = await syncOneSceneFromUav({
    ip: '10.0.0.1',
    port: '8071',
    uavId: 'u1',
    sceneKey,
    sceneFolderPath: uavScene,
    syncSessionId: 'sess-2',
    selection: {
      includePcd: true,
      includeMappingVideo: false,
      routeNames: [],
      inspectRelPaths: [],
    },
  });
  assert.equal(noVideo.ok, true);
  assert.equal(noVideo.mappingVideoAction, 'skipped');
});

test('compareInspectTaskDirectory lists album as one folder, not each PNG', async () => {
  const srcTask = path.join(runtimeDir, 'album-compare', 'src');
  const destTask = path.join(runtimeDir, 'album-compare', 'dest');
  const srcAlbum = path.join(srcTask, '相册');
  await fsp.mkdir(srcAlbum, { recursive: true });
  await fsp.writeFile(path.join(srcTask, '任务详情.json'), '{"taskId":"t1"}');
  await fsp.writeFile(path.join(srcAlbum, '1.png'), 'photo-one');
  await fsp.writeFile(path.join(srcAlbum, '2.png'), 'photo-two');
  await fsp.writeFile(path.join(srcAlbum, '3.png'), 'photo-three');

  const cmp = await compareInspectTaskDirectory(srcTask, destTask);
  const rels = cmp.toCopy.map((f) => f.relPath).sort();
  assert.deepEqual(rels, ['任务详情.json', '相册']);
  const album = cmp.toCopy.find((f) => f.relPath === '相册');
  assert.equal(album.action, 'added');
  assert.equal(album.size, 'photo-one'.length + 'photo-two'.length + 'photo-three'.length);

  await fsp.mkdir(path.join(destTask, '相册'), { recursive: true });
  await fsp.writeFile(path.join(destTask, '相册', '1.png'), 'photo-old');
  await fsp.writeFile(path.join(destTask, '相册', '2.png'), 'photo-two');
  const cmp2 = await compareInspectTaskDirectory(srcTask, destTask);
  const album2 = cmp2.toCopy.find((f) => f.relPath === '相册');
  assert.ok(album2);
  assert.equal(album2.action, 'updated');
  assert.equal(
    cmp2.toCopy.some((f) => String(f.relPath).includes('.png')),
    false,
  );
});

test('compareInspectResultsFromUav uses task/相册 instead of task/相册/*.png', async () => {
  const sceneKey = 'album-preview';
  const taskId = 'TASK_INSPECT_ALBUM01';
  const uavScene = path.join(runtimeDir, 'uav-scene-album', sceneKey);
  const srcAlbum = path.join(uavScene, 'inspect-result', taskId, '相册');
  await fsp.mkdir(srcAlbum, { recursive: true });
  await fsp.writeFile(path.join(srcAlbum, '1.png'), 'a');
  await fsp.writeFile(path.join(srcAlbum, '2.png'), 'b');
  await fsp.writeFile(path.join(uavScene, 'inspect-result', taskId, 'visible.mp4'), 'vid');
  await fsp.writeFile(path.join(uavScene, 'inspect-result', taskId, '视频.mp4'), 'legacy');
  await fsp.writeFile(path.join(uavScene, 'inspect-result', taskId, 'infrared.mp4'), 'ir');

  const toCopy = await compareInspectResultsFromUav(uavScene, sceneKey);
  const rels = toCopy.map((f) => f.relPath).sort();
  assert.deepEqual(rels, [`${taskId}/infrared.mp4`, `${taskId}/visible.mp4`, `${taskId}/相册`]);
});

test('syncInspectTaskDirectory copies all album files when 相册 folder is selected', async () => {
  const srcTask = path.join(runtimeDir, 'album-sync', 'src');
  const destTask = path.join(runtimeDir, 'album-sync', 'dest');
  const srcAlbum = path.join(srcTask, '相册');
  await fsp.mkdir(srcAlbum, { recursive: true });
  await fsp.writeFile(path.join(srcTask, '任务详情.json'), '{"skip":true}');
  await fsp.writeFile(path.join(srcAlbum, '1.png'), 'one');
  await fsp.writeFile(path.join(srcAlbum, '2.png'), 'two');

  const stats = await syncInspectTaskDirectory(srcTask, destTask, copyFile, {
    allowRelPaths: new Set(['相册']),
  });
  assert.equal(stats.copied, 2);
  assert.equal(await fsp.readFile(path.join(destTask, '相册', '1.png'), 'utf8'), 'one');
  assert.equal(await fsp.readFile(path.join(destTask, '相册', '2.png'), 'utf8'), 'two');
  assert.equal(await fsp.access(path.join(destTask, '任务详情.json')).then(() => true, () => false), false);
});

test('inspect pcd sha256 record is copied with the point cloud and not listed', async () => {
  const srcTask = path.join(runtimeDir, 'pcd-hash-select', 'src');
  const destTask = path.join(runtimeDir, 'pcd-hash-select', 'dest');
  await fsp.mkdir(srcTask, { recursive: true });
  await fsp.writeFile(path.join(srcTask, '任务详情.json'), '{"taskId":"t-hash"}');
  await fsp.writeFile(path.join(srcTask, '点云.pcd'), 'pcd-bytes');
  await fsp.writeFile(path.join(srcTask, '点云.pcd.sha256.json'), '{"sha256":"abc"}\n');

  const cmp = await compareInspectTaskDirectory(srcTask, destTask);
  assert.deepEqual(
    cmp.toCopy.map((f) => f.relPath).sort(),
    ['任务详情.json', '点云.pcd'],
  );

  const pcdOnly = await syncInspectTaskDirectory(srcTask, destTask, copyFile, {
    allowRelPaths: new Set(['点云.pcd']),
  });
  assert.equal(pcdOnly.copied, 2);
  assert.equal(await fsp.readFile(path.join(destTask, '点云.pcd'), 'utf8'), 'pcd-bytes');
  assert.equal(await fsp.readFile(path.join(destTask, '点云.pcd.sha256.json'), 'utf8'), '{"sha256":"abc"}\n');
  assert.equal(await fsp.access(path.join(destTask, '任务详情.json')).then(() => true, () => false), false);

  const sceneKey = 'hash-preview';
  const taskId = 'TASK_INSPECT_HASH01';
  const uavScene = path.join(runtimeDir, 'uav-scene-hash', sceneKey);
  const uavTask = path.join(uavScene, 'inspect-result', taskId);
  await fsp.mkdir(uavTask, { recursive: true });
  await fsp.writeFile(path.join(uavTask, '点云.pcd'), 'pcd-live');
  await fsp.writeFile(path.join(uavTask, '点云.pcd.sha256.json'), '{"sha256":"live"}\n');

  const listed = await compareInspectResultsFromUav(uavScene, sceneKey);
  assert.deepEqual(listed.map((f) => f.relPath), [`${taskId}/点云.pcd`]);

  const totals = await syncInspectResultsFromUav(uavScene, sceneKey, {
    allowInspectRelPaths: new Set([`${taskId}/点云.pcd`]),
  });
  assert.equal(totals.copied, 2);
  const saved = sceneInspectTaskDir(sceneKey, taskId);
  assert.equal(await fsp.readFile(path.join(saved, '点云.pcd.sha256.json'), 'utf8'), '{"sha256":"live"}\n');
});

test('syncInspectResultsFromUav copies album files when inspectRelPaths is task/相册', async () => {
  const sceneKey = 'album-select';
  const taskId = 'TASK_INSPECT_ALBUM02';
  const uavScene = path.join(runtimeDir, 'uav-scene-album-select', sceneKey);
  const srcTask = path.join(uavScene, 'inspect-result', taskId);
  await fsp.mkdir(path.join(srcTask, '相册'), { recursive: true });
  await fsp.writeFile(path.join(srcTask, '任务详情.json'), '{"keep":false}');
  await fsp.writeFile(path.join(srcTask, '相册', '1.png'), 'shot');

  const totals = await syncInspectResultsFromUav(uavScene, sceneKey, {
    allowInspectRelPaths: new Set([`${taskId}/相册`]),
  });
  assert.equal(totals.copied, 1);
  const destTask = sceneInspectTaskDir(sceneKey, taskId);
  assert.equal(await fsp.readFile(path.join(destTask, '相册', '1.png'), 'utf8'), 'shot');
  assert.equal(await fsp.access(path.join(destTask, '任务详情.json')).then(() => true, () => false), false);
});
