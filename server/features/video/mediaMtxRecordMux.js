'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { resolveFfmpegExecutable } = require('./ffmpegPath');

const MUX_TIMEOUT_MIN_MS = 30000;
const MUX_TIMEOUT_MAX_MS = 30 * 60 * 1000;
const MUX_BYTES_PER_EXTRA_SECOND = 8 * 1024 * 1024;

function isSegmentName(name) {
  return String(name || '').toLowerCase().endsWith('.ts');
}

/** Floor 30s, plus 1s per 8MB, capped at 30 minutes. */
function muxTimeoutMs(totalBytes) {
  const bytes = Number(totalBytes) > 0 ? Number(totalBytes) : 0;
  const extraMs = Math.ceil(bytes / MUX_BYTES_PER_EXTRA_SECOND) * 1000;
  return Math.min(MUX_TIMEOUT_MIN_MS + extraMs, MUX_TIMEOUT_MAX_MS);
}

async function listSegmentFiles(dir) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSegmentName(entry.name) || entry.name === 'concat.txt') continue;
    const fullPath = path.join(dir, entry.name);
    const st = await fsp.stat(fullPath);
    files.push({ name: entry.name, fullPath, size: st.size, mtimeMs: st.mtimeMs });
  }
  files.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return files;
}

async function waitForSegments(dir, { timeoutMs = 12000, stableMs = 1200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastKey = '';
  let lastChange = Date.now();
  while (Date.now() < deadline) {
    const files = await listSegmentFiles(dir);
    const key = files.map((f) => `${f.name}:${f.size}`).join('|');
    if (key !== lastKey) {
      lastKey = key;
      lastChange = Date.now();
    }
    if (files.length > 0 && Date.now() - lastChange >= stableMs) {
      return files;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return listSegmentFiles(dir);
}

function runFfmpeg(args, timeoutMs = MUX_TIMEOUT_MIN_MS) {
  const executable = resolveFfmpegExecutable();
  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      const err = new Error('ffmpeg_mux_timeout');
      err.stderr = stderr;
      reject(err);
    }, timeoutMs);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ code, stderr });
        return;
      }
      const err = new Error(`ffmpeg_mux_exit_${code}`);
      err.stderr = stderr;
      reject(err);
    });
  });
}

function concatListLine(filePath) {
  const posix = String(filePath).replace(/\\/g, '/').replace(/'/g, "'\\''");
  return `file '${posix}'`;
}

function remuxArgs(inputPath, destPath) {
  return ['-y', '-i', inputPath, '-an', '-c', 'copy', '-movflags', '+faststart', destPath];
}

function concatArgs(listPath, destPath) {
  return [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    '-an',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    destPath,
  ];
}

async function muxSegmentsToMp4(segmentDir, destPath, { spawnFfmpeg = runFfmpeg } = {}) {
  const files = await listSegmentFiles(segmentDir);
  if (!files.length) {
    return { ok: false, reason: 'no_segments' };
  }
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const timeoutMs = muxTimeoutMs(totalBytes);

  if (files.length === 1) {
    try {
      await spawnFfmpeg(remuxArgs(files[0].fullPath, destPath), timeoutMs);
      return { ok: true, method: 'remux', segmentCount: 1, destPath };
    } catch (err) {
      return {
        ok: false,
        method: 'remux',
        segmentCount: 1,
        reason: err && err.message ? err.message : 'ffmpeg_mux_failed',
      };
    }
  }

  const listPath = path.join(segmentDir, 'concat.txt');
  await fsp.writeFile(listPath, `${files.map((f) => concatListLine(f.fullPath)).join('\n')}\n`, 'utf8');
  try {
    await spawnFfmpeg(concatArgs(listPath, destPath), timeoutMs);
    return { ok: true, method: 'concat', segmentCount: files.length, destPath };
  } catch (err) {
    await fsp.copyFile(files[0].fullPath, destPath);
    return {
      ok: true,
      method: 'copy_fallback',
      segmentCount: files.length,
      destPath,
      error: err && err.message ? err.message : 'ffmpeg_mux_failed',
    };
  }
}

async function removeSegmentDir(segmentDir) {
  try {
    await fsp.rm(segmentDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Remux or concat success means every segment is in dest; copy_fallback must keep shards. */
function shouldDeleteSegmentDir(muxResult) {
  return Boolean(
    muxResult &&
      muxResult.ok &&
      (muxResult.method === 'concat' || muxResult.method === 'remux'),
  );
}

module.exports = {
  listSegmentFiles,
  waitForSegments,
  muxTimeoutMs,
  muxSegmentsToMp4,
  removeSegmentDir,
  shouldDeleteSegmentDir,
};
