'use strict';

const path = require('path');
const fsp = require('fs').promises;
const { runtimeDir } = require('../../runtimePaths');
const { sha256File } = require('./sceneStorage');

const state = {
  files: {},
  previews: {},
};
let loaded = false;
let loadPromise = null;
let saveTimer = null;

function cacheFilePath() {
  return path.join(runtimeDir, 'data', 'scene-sync-fingerprints.json');
}

function fingerprintKey(filePath) {
  return String(filePath || '').replace(/\//g, '\\').toLowerCase();
}

function roundMtime(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

async function ensureLoaded() {
  if (loaded) return;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const raw = await fsp.readFile(cacheFilePath(), 'utf8');
        const parsed = JSON.parse(raw);
        state.files = parsed && parsed.files && typeof parsed.files === 'object' ? parsed.files : {};
        state.previews = parsed && parsed.previews && typeof parsed.previews === 'object' ? parsed.previews : {};
      } catch {
        state.files = {};
        state.previews = {};
      }
      loaded = true;
    })();
  }
  await loadPromise;
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow().catch(() => {});
  }, 300);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

async function saveNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const file = cacheFilePath();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(state));
  try {
    await fsp.unlink(file);
  } catch {
    // first write
  }
  await fsp.rename(tmp, file);
}

function rememberFingerprint(filePath, stat, sha256) {
  if (!filePath || !stat || !sha256) return;
  const key = fingerprintKey(filePath);
  const entry = {
    size: Number(stat.size) || 0,
    mtimeMs: roundMtime(stat.mtimeMs),
    sha256: String(sha256).trim().toLowerCase(),
  };
  ensureLoaded()
    .then(() => {
      state.files[key] = entry;
      scheduleSave();
    })
    .catch(() => {});
}

async function sha256Cached(filePath, stat) {
  await ensureLoaded();
  let fileStat = stat;
  if (!fileStat || !Number(fileStat.size)) {
    const st = await fsp.stat(filePath);
    fileStat = { size: st.size, mtimeMs: st.mtimeMs };
  }
  const key = fingerprintKey(filePath);
  const size = Number(fileStat.size) || 0;
  const mtimeMs = roundMtime(fileStat.mtimeMs);
  const hit = state.files[key];
  if (hit && hit.sha256 && hit.size === size && hit.mtimeMs === mtimeMs) {
    return hit.sha256;
  }
  const sha256 = await sha256File(filePath);
  state.files[key] = { size, mtimeMs, sha256 };
  scheduleSave();
  return sha256;
}

function getPreviewCache(ip, mode) {
  const host = String(ip || '').trim();
  const bucket = state.previews[host];
  if (!bucket || !bucket[mode] || !bucket[mode].signature) return null;
  return bucket[mode];
}

async function setPreviewCache(ip, mode, signature, result) {
  await ensureLoaded();
  const host = String(ip || '').trim();
  if (!host || !signature || !result || result.ok === false) return;
  const stored = JSON.parse(JSON.stringify(result));
  delete stored.cacheHit;
  if (!state.previews[host]) state.previews[host] = {};
  state.previews[host][mode] = { signature, result: stored };
  await saveNow();
}

module.exports = {
  ensureLoaded,
  rememberFingerprint,
  sha256Cached,
  getPreviewCache,
  setPreviewCache,
  fingerprintKey,
};
