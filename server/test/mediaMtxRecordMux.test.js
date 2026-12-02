'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const {
  muxSegmentsToMp4,
  muxTimeoutMs,
  listSegmentFiles,
  shouldDeleteSegmentDir,
} = require('../features/video/mediaMtxRecordMux');

test('muxSegmentsToMp4 remuxes a single mpegts segment into mp4', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtx-mux-'));
  const segmentDir = path.join(dir, 'segments');
  const destPath = path.join(dir, 'inspect-result', 'TASK_INSPECT_X', 'visible.mp4');
  fs.mkdirSync(segmentDir, { recursive: true });
  fs.writeFileSync(path.join(segmentDir, '2026-08-19_12-00-00-000000.ts'), 'ts-bytes');

  let capturedArgs = null;
  const result = await muxSegmentsToMp4(segmentDir, destPath, {
    spawnFfmpeg: async (args) => {
      capturedArgs = args;
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, 'remuxed');
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, 'remux');
  assert.ok(capturedArgs.includes('-c'));
  assert.ok(capturedArgs.includes('copy'));
  assert.ok(capturedArgs.includes('+faststart'));
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'remuxed');
});

test('muxSegmentsToMp4 concatenates multiple segments via ffmpeg helper', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtx-mux-'));
  const segmentDir = path.join(dir, 'segments');
  const destPath = path.join(dir, 'scene', 'visible.mp4');
  fs.mkdirSync(segmentDir, { recursive: true });
  fs.writeFileSync(path.join(segmentDir, 'a.ts'), 'aaa');
  fs.writeFileSync(path.join(segmentDir, 'b.ts'), 'bbb');

  let capturedArgs = null;
  const result = await muxSegmentsToMp4(segmentDir, destPath, {
    spawnFfmpeg: async (args) => {
      capturedArgs = args;
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, 'muxed');
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.method, 'concat');
  assert.ok(capturedArgs.includes('concat'));
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'muxed');
  const files = await listSegmentFiles(segmentDir);
  assert.equal(files.length, 2);
});

test('muxSegmentsToMp4 copy_fallback keeps every segment after concat failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtx-mux-'));
  const segmentDir = path.join(dir, 'segments');
  const destPath = path.join(dir, 'scene', 'visible.mp4');
  fs.mkdirSync(segmentDir, { recursive: true });
  fs.writeFileSync(path.join(segmentDir, 'a.ts'), 'first');
  fs.writeFileSync(path.join(segmentDir, 'b.ts'), 'second');

  const result = await muxSegmentsToMp4(segmentDir, destPath, {
    spawnFfmpeg: async () => {
      throw new Error('ffmpeg_mux_failed');
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.method, 'copy_fallback');
  assert.equal(fs.readFileSync(destPath, 'utf8'), 'first');
  const files = await listSegmentFiles(segmentDir);
  assert.equal(files.length, 2);
  assert.equal(fs.readFileSync(path.join(segmentDir, 'b.ts'), 'utf8'), 'second');
});

test('muxTimeoutMs grows with segment bytes and stays capped', () => {
  assert.equal(muxTimeoutMs(0), 30000);
  assert.equal(muxTimeoutMs(8 * 1024 * 1024), 31000);
  assert.equal(muxTimeoutMs(16 * 1024 * 1024), 32000);
  assert.equal(muxTimeoutMs(16 * 1024 * 1024 * 1024), 30 * 60 * 1000);
});

test('shouldDeleteSegmentDir is true after remux or concat succeeds', () => {
  assert.equal(shouldDeleteSegmentDir({ ok: true, method: 'concat' }), true);
  assert.equal(shouldDeleteSegmentDir({ ok: true, method: 'remux' }), true);
  assert.equal(shouldDeleteSegmentDir({ ok: true, method: 'copy' }), false);
  assert.equal(shouldDeleteSegmentDir({ ok: false, method: 'remux' }), false);
  assert.equal(shouldDeleteSegmentDir({ ok: true, method: 'copy_fallback', error: 'ffmpeg_mux_failed' }), false);
  assert.equal(shouldDeleteSegmentDir({ ok: false, reason: 'no_segments' }), false);
  assert.equal(shouldDeleteSegmentDir(null), false);
});
