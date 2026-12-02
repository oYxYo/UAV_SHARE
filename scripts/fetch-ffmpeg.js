'use strict';

const fs = require('fs');
const fsp = fs.promises;
const https = require('https');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FFMPEG_URL =
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';

const repoDir = path.resolve(__dirname, '..');
const defaultDest = path.join(repoDir, 'tools', 'ffmpeg', 'windows', 'ffmpeg.exe');

function parseCopyDest(argv) {
  const index = argv.indexOf('--copy');
  if (index === -1) return null;
  const raw = argv[index + 1];
  if (!raw) throw new Error('fetch-ffmpeg --copy requires a destination path');
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

function download(url, dest, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'uav-ver2-fetch-ffmpeg' } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error('ffmpeg_download_redirect_limit'));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        download(next, dest, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`ffmpeg_download_http_${status}`));
        return;
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', reject);
    });
    req.on('error', reject);
  });
}

function findFfmpegExe(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFfmpegExe(full);
      if (nested) return nested;
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase() === 'ffmpeg.exe') return full;
  }
  return null;
}

async function ensureFfmpeg(dest) {
  if (fs.existsSync(dest)) {
    console.log(`ffmpeg already present: ${dest}`);
    return dest;
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'uav-ffmpeg-'));
  const zipPath = path.join(tmp, 'ffmpeg.zip');
  const extractDir = path.join(tmp, 'extract');
  await fsp.mkdir(extractDir, { recursive: true });
  console.log(`Downloading ffmpeg to ${dest}`);
  try {
    await download(FFMPEG_URL, zipPath);
    const extracted = spawnSync('tar', ['-xf', zipPath, '-C', extractDir], { stdio: 'inherit' });
    if (extracted.status !== 0) {
      throw new Error(`ffmpeg_extract_failed_${extracted.status}`);
    }
    const exe = findFfmpegExe(extractDir);
    if (!exe) throw new Error('ffmpeg_exe_missing_in_archive');
    await fsp.copyFile(exe, dest);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
  console.log(`Saved ${dest}`);
  return dest;
}

async function main() {
  const dest = await ensureFfmpeg(defaultDest);
  const copyDest = parseCopyDest(process.argv.slice(2));
  if (!copyDest || path.resolve(copyDest) === path.resolve(dest)) return;
  await fsp.mkdir(path.dirname(copyDest), { recursive: true });
  await fsp.copyFile(dest, copyDest);
  console.log(`Copied ffmpeg to ${copyDest}`);
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
