'use strict';

const fs = require('fs');
const path = require('path');
const { runtimeDir, repoDir } = require('../../runtimePaths');

function bundledFfmpegPath() {
  if (process.pkg) {
    return path.join(runtimeDir, 'tools', 'ffmpeg', 'ffmpeg.exe');
  }
  return path.join(repoDir, 'tools', 'ffmpeg', 'windows', 'ffmpeg.exe');
}

/**
 * Private ffmpeg.exe when the package includes one.
 * Unpackaged dev falls back to PATH only when that file is absent.
 */
function resolveFfmpegExecutable() {
  const override = process.env.FFMPEG_PATH;
  if (override != null && String(override).trim() !== '') {
    const raw = String(override).trim();
    return path.isAbsolute(raw) ? raw : path.resolve(runtimeDir, raw);
  }
  const bundled = bundledFfmpegPath();
  if (process.pkg || fs.existsSync(bundled)) return bundled;
  return 'ffmpeg';
}

module.exports = {
  bundledFfmpegPath,
  resolveFfmpegExecutable,
};
