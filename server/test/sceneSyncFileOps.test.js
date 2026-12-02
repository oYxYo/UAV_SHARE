'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-sync-file-ops-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { sha256File } = require('../features/scene/sceneStorage');
const {
  syncFileIfChanged,
  compareFileIfChanged,
  compareMissionPcdFromSource,
  syncMissionPcdFromSource,
  isVideoFile,
} = require('../features/scene/sceneSyncFileOps');

async function writePcdRecord(pcdPath, sha256, size) {
  const record = {
    algorithm: 'SHA-256',
    fileName: path.basename(pcdPath),
    size,
    sha256,
  };
  await fsp.writeFile(`${pcdPath}.sha256.json`, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

async function copyFile(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.copyFile(src, dest);
}

test('syncMissionPcdFromSource skips copy when meta hash and size match', async () => {
  const dir = path.join(runtimeDir, 'mission-skip');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.pcd');
  const dest = path.join(dir, 'dest.pcd');
  await fsp.writeFile(src, 'mission-pcd-v1');
  await fsp.writeFile(dest, 'mission-pcd-v0');
  const hash = await sha256File(src);

  let copyCalls = 0;
  const result = await syncMissionPcdFromSource({
    srcPcd: src,
    destPcd: dest,
    prev: {
      mission: {
        available: true,
        pcdSha256: hash,
        pcdSize: (await fsp.stat(src)).size,
      },
    },
    copyFile: async () => {
      copyCalls += 1;
    },
  });

  assert.equal(result.action, 'skipped');
  assert.equal(copyCalls, 0);
  assert.equal(await fsp.readFile(dest, 'utf8'), 'mission-pcd-v0');
});

test('syncMissionPcdFromSource copies when hash differs', async () => {
  const dir = path.join(runtimeDir, 'mission-copy');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.pcd');
  const dest = path.join(dir, 'dest.pcd');
  await fsp.writeFile(src, 'mission-pcd-v2');
  await fsp.writeFile(dest, 'mission-pcd-v1');

  const result = await syncMissionPcdFromSource({
    srcPcd: src,
    destPcd: dest,
    prev: {
      mission: {
        available: true,
        pcdSha256: await sha256File(dest),
        pcdSize: (await fsp.stat(dest)).size,
      },
    },
    copyFile: copyFile,
  });

  assert.equal(result.action, 'updated');
  assert.equal(await fsp.readFile(dest, 'utf8'), 'mission-pcd-v2');
});

test('mission pcd uses sidecar records when file sizes match', async () => {
  const dir = path.join(runtimeDir, 'mission-record');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.pcd');
  const dest = path.join(dir, 'dest.pcd');
  await fsp.writeFile(src, 'pcd-bytes-a');
  await fsp.writeFile(dest, 'pcd-bytes-b');
  const sameHash = 'a'.repeat(64);
  const size = (await fsp.stat(src)).size;
  await writePcdRecord(src, sameHash, size);
  await writePcdRecord(dest, sameHash, size);

  const skipped = await compareMissionPcdFromSource({ srcPcd: src, destPcd: dest, prev: null });
  assert.equal(skipped.action, 'skipped');
  assert.equal(skipped.pcdSha256, sameHash);
  assert.equal(await fsp.readFile(dest, 'utf8'), 'pcd-bytes-b');

  await writePcdRecord(src, 'b'.repeat(64), size);
  const updated = await compareMissionPcdFromSource({
    srcPcd: src,
    destPcd: dest,
    prev: { mission: { available: true } },
  });
  assert.equal(updated.action, 'updated');
  assert.equal(updated.pcdSha256, 'b'.repeat(64));

  const result = await syncMissionPcdFromSource({
    srcPcd: src,
    destPcd: dest,
    prev: { mission: { available: true } },
    copyFile,
  });
  assert.equal(result.action, 'updated');
  assert.equal(result.pcdSha256, 'b'.repeat(64));
  assert.equal(await fsp.readFile(dest, 'utf8'), 'pcd-bytes-a');
  assert.equal(
    JSON.parse(await fsp.readFile(`${dest}.sha256.json`, 'utf8')).sha256,
    'b'.repeat(64),
  );
});

test('pcd sidecar is ignored when its size does not match the file', async () => {
  const dir = path.join(runtimeDir, 'mission-stale-record');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'src.pcd');
  const dest = path.join(dir, 'dest.pcd');
  await fsp.writeFile(src, 'pcd-bytes-a');
  await fsp.writeFile(dest, 'pcd-bytes-b');
  const size = (await fsp.stat(src)).size;
  await writePcdRecord(src, 'c'.repeat(64), size + 1);
  await writePcdRecord(dest, 'c'.repeat(64), size + 1);

  const cmp = await compareFileIfChanged(src, dest);
  assert.equal(cmp.action, 'updated');
});

test('syncFileIfChanged skips video when size matches without re-copying', async () => {
  const dir = path.join(runtimeDir, 'video-skip');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'clip.mp4');
  const dest = path.join(dir, 'clip-copy.mp4');
  const size = 1024;
  await fsp.writeFile(src, Buffer.alloc(size, 0xab));
  await fsp.writeFile(dest, Buffer.alloc(size, 0xcd));

  assert.ok(isVideoFile(src));
  assert.equal(await syncFileIfChanged(src, dest, copyFile), 'skipped');
  assert.equal((await fsp.readFile(dest))[0], 0xcd);
});

test('syncFileIfChanged hashes non-video when size matches', async () => {
  const dir = path.join(runtimeDir, 'pcd-hash');
  await fsp.mkdir(dir, { recursive: true });
  const src = path.join(dir, 'a.pcd');
  const dest = path.join(dir, 'b.pcd');
  await fsp.writeFile(src, Buffer.alloc(32, 0x01));
  await fsp.writeFile(dest, Buffer.alloc(32, 0x02));

  assert.equal(await syncFileIfChanged(src, dest, copyFile), 'copied');
  assert.deepEqual(await fsp.readFile(dest), Buffer.alloc(32, 0x01));
});
