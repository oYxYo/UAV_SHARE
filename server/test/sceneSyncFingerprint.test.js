'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-sync-fp-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { sha256Cached, rememberFingerprint, ensureLoaded } = require('../features/scene/sceneSyncFingerprint');

test('sha256Cached reads the file once when size and mtime stay the same', async () => {
  const filePath = path.join(runtimeDir, 'cube.pcd');
  await fsp.writeFile(filePath, 'pcd-body');
  const st = await fsp.stat(filePath);
  const stat = { size: st.size, mtimeMs: st.mtimeMs };
  const orig = fs.createReadStream;
  let reads = 0;
  fs.createReadStream = function (...args) {
    reads += 1;
    return orig.apply(this, args);
  };
  try {
    const first = await sha256Cached(filePath, stat);
    const second = await sha256Cached(filePath, stat);
    assert.equal(first, second);
    assert.equal(reads, 1);
    const changed = await sha256Cached(filePath, { size: stat.size, mtimeMs: stat.mtimeMs + 5000 });
    assert.equal(changed, first);
    assert.equal(reads, 2);
  } finally {
    fs.createReadStream = orig;
  }
});

test('sha256Cached reuses a hash remembered from the copied record', async () => {
  const filePath = path.join(runtimeDir, 'copied.pcd');
  await fsp.writeFile(filePath, 'copied-pcd');
  const st = await fsp.stat(filePath);
  const stat = { size: st.size, mtimeMs: st.mtimeMs };
  const remembered = 'd'.repeat(64);
  await ensureLoaded();
  rememberFingerprint(filePath, stat, remembered);
  await new Promise((resolve) => setImmediate(resolve));

  const orig = fs.createReadStream;
  let reads = 0;
  fs.createReadStream = function (...args) {
    reads += 1;
    return orig.apply(this, args);
  };
  try {
    assert.equal(await sha256Cached(filePath, stat), remembered);
    assert.equal(reads, 0);
  } finally {
    fs.createReadStream = orig;
  }
});
