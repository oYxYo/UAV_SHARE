'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const {
  mediaMtxPathName,
  whepPlayUrl,
  isPathReady,
  recordingRecordPath,
  recordingSegmentDir,
} = require('../features/video/mediaMtx');

test('mediaMtxPathName sanitizes serialNumber for MediaMTX path names', () => {
  assert.equal(mediaMtxPathName('UA-6F04-2407-000001-W'), 'uav_UA-6F04-2407-000001-W');
  assert.equal(mediaMtxPathName('ua-test-2407-008076-s'), 'uav_UA-TEST-2407-008076-S');
  assert.equal(mediaMtxPathName(''), '');
});

test('whepPlayUrl uses localhost public base and encoded path', () => {
  const prev = process.env.MEDIAMTX_WEBRTC_PUBLIC_URL;
  process.env.MEDIAMTX_WEBRTC_PUBLIC_URL = 'http://localhost:8889';
  try {
    assert.equal(
      whepPlayUrl('uav_UA-6F04-2407-000001-W'),
      'http://localhost:8889/uav_UA-6F04-2407-000001-W/whep',
    );
  } finally {
    if (prev == null) delete process.env.MEDIAMTX_WEBRTC_PUBLIC_URL;
    else process.env.MEDIAMTX_WEBRTC_PUBLIC_URL = prev;
  }
});

test('isPathReady requires ready or tracks, not online/available alone', () => {
  assert.equal(isPathReady(null), false);
  assert.equal(isPathReady({}), false);
  assert.equal(isPathReady({ ready: false, tracks: [] }), false);
  assert.equal(isPathReady({ ready: true }), true);
  assert.equal(isPathReady({ available: true }), false);
  assert.equal(isPathReady({ online: true }), false);
  assert.equal(isPathReady({ tracks: [{ codec: 'H264' }] }), true);
});

test('recordingRecordPath includes %path and lands in the segment directory', () => {
  const pathName = 'uav_UA-6F04-2407-000001-W';
  const taskId = 'TASK_INSPECT_65PFAEYRMA';
  const recPath = recordingRecordPath(pathName, taskId);
  assert.ok(recPath.includes('%path'), `recordPath must contain %path: ${recPath}`);
  assert.ok(recPath.includes(taskId), recPath);
  assert.ok(recPath.endsWith('/%Y-%m-%d_%H-%M-%S-%f'), recPath);
  const expanded = recPath.replace('%path', pathName);
  const expectedDir = recordingSegmentDir(pathName, taskId).replace(/\\/g, '/');
  assert.equal(expanded.slice(0, expectedDir.length), expectedDir);
});
