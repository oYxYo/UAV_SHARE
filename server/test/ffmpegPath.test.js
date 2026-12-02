'use strict';

const assert = require('assert/strict');
const path = require('path');
const { test } = require('node:test');
const { bundledFfmpegPath, resolveFfmpegExecutable } = require('../features/video/ffmpegPath');

test('bundled ffmpeg path stays beside the app and off PATH', () => {
  const bundled = bundledFfmpegPath();
  assert.equal(path.basename(bundled).toLowerCase(), 'ffmpeg.exe');
  assert.ok(bundled.includes(`${path.sep}tools${path.sep}ffmpeg${path.sep}`), bundled);
});

test('FFMPEG_PATH overrides the bundled executable', () => {
  const prev = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = path.join('D:', 'vendor', 'ffmpeg.exe');
  try {
    assert.equal(resolveFfmpegExecutable(), path.join('D:', 'vendor', 'ffmpeg.exe'));
  } finally {
    if (prev == null) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prev;
  }
});
