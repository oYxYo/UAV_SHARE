'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir, repoDir } = require('../../runtimePaths');

const DEFAULT_API_URL = 'http://127.0.0.1:9997';
const DEFAULT_METRICS_URL = 'http://127.0.0.1:9998/metrics';
const DEFAULT_WEBRTC_PORT = 8889;
const READY_TIMEOUT_MS = 12000;
const REQUEST_TIMEOUT_MS = 4000;

/** @type {import('child_process').ChildProcess | null} */
let child = null;
let spawnedByUs = false;
let starting = null;

function isEnabled() {
  const raw = process.env.MEDIAMTX_ENABLED;
  if (raw == null || raw === '') return true;
  return raw !== '0' && String(raw).toLowerCase() !== 'false';
}

function apiBaseUrl() {
  return String(process.env.MEDIAMTX_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
}

function metricsUrl() {
  return String(process.env.MEDIAMTX_METRICS_URL || DEFAULT_METRICS_URL);
}

function webrtcPort() {
  const n = Number(process.env.MEDIAMTX_WEBRTC_PORT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_WEBRTC_PORT;
}

function webrtcPublicBase() {
  return String(process.env.MEDIAMTX_WEBRTC_PUBLIC_URL || `http://localhost:${webrtcPort()}`).replace(
    /\/+$/,
    '',
  );
}

function recordingsRoot() {
  if (process.env.MEDIAMTX_RECORDINGS_DIR) {
    return path.resolve(process.env.MEDIAMTX_RECORDINGS_DIR);
  }
  return path.join(runtimeDir, 'data', 'mediamtx-recordings');
}

function mediaMtxPathName(serialNumber, camera = 'visible') {
  const safeSn = String(serialNumber || '')
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-Z-]/g, '-');
  if (!safeSn) return '';
  return camera === 'infrared' ? `uav_${safeSn}_ir` : `uav_${safeSn}`;
}

function whepPlayUrl(pathName) {
  return `${webrtcPublicBase()}/${encodeURIComponent(pathName)}/whep`;
}

function toPosixPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/');
}

function recordingSegmentDir(pathName, taskId) {
  const safeTask = String(taskId || 'task').replace(/[^0-9A-Za-z._-]/g, '_');
  return path.join(recordingsRoot(), pathName, safeTask);
}

function recordingRecordPath(_pathName, taskId) {
  const safeTask = String(taskId || 'task').replace(/[^0-9A-Za-z._-]/g, '_');
  // MediaMTX v1.20+ rejects recordPath unless it contains the literal "%path"
  // token (expanded to the path name, e.g. uav_UA-6F04-2407-000001-W).
  return `${toPosixPath(recordingsRoot())}/%path/${safeTask}/%Y-%m-%d_%H-%M-%S-%f`;
}

function resolveMediaMtxFiles() {
  if (process.env.MEDIAMTX_PATH) {
    const executable = path.isAbsolute(process.env.MEDIAMTX_PATH)
      ? process.env.MEDIAMTX_PATH
      : path.resolve(runtimeDir, process.env.MEDIAMTX_PATH);
    const conf =
      process.env.MEDIAMTX_CONF ||
      path.join(path.dirname(executable), 'mediamtx.uav.yml');
    return { executable, conf };
  }

  if (process.pkg) {
    const dir = path.join(runtimeDir, 'tools', 'mediamtx');
    return {
      executable: path.join(dir, 'mediamtx.exe'),
      conf: process.env.MEDIAMTX_CONF || path.join(dir, 'mediamtx.uav.yml'),
    };
  }

  const dir = path.join(repoDir, 'tools', 'mediamtx', 'windows');
  return {
    executable: path.join(dir, 'mediamtx.exe'),
    conf: process.env.MEDIAMTX_CONF || path.join(dir, 'mediamtx.uav.yml'),
  };
}

function requestJson(method, pathname, body, timeoutMs = REQUEST_TIMEOUT_MS) {
  const target = new URL(pathname, `${apiBaseUrl()}/`);
  const payload = body == null ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = { raw: text };
            }
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ status: res.statusCode, json });
            return;
          }
          const err = new Error(
            (json && (json.error || json.message)) || `mediamtx_http_${res.statusCode}`,
          );
          err.status = res.statusCode;
          err.body = json;
          reject(err);
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error('mediamtx_timeout'));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function requestText(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(text);
            return;
          }
          const err = new Error(`mediamtx_metrics_${res.statusCode}`);
          err.status = res.statusCode;
          reject(err);
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error('mediamtx_timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function pingApi(timeoutMs = REQUEST_TIMEOUT_MS) {
  await requestJson('GET', '/v3/paths/list?page=0&itemsPerPage=1', null, timeoutMs);
  return true;
}

async function waitUntilReady(timeoutMs = READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      await pingApi();
      return true;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  const wrapped = new Error('mediamtx_not_ready');
  wrapped.cause = lastError;
  throw wrapped;
}

function spawnProcess() {
  const files = resolveMediaMtxFiles();
  if (!fs.existsSync(files.executable)) {
    const err = new Error('mediamtx_exe_not_found');
    err.executable = files.executable;
    throw err;
  }
  if (!fs.existsSync(files.conf)) {
    const err = new Error('mediamtx_conf_not_found');
    err.conf = files.conf;
    throw err;
  }

  logger.info(
    baseLogFields({
      route: 'MEDIAMTX_START',
      status: 100,
      error: null,
      executable: files.executable,
      conf: files.conf,
    }),
    `[mediamtx] starting ${files.executable}`,
  );

  const proc = spawn(files.executable, [files.conf], {
    cwd: path.dirname(files.executable),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  proc.stdout.on('data', (chunk) => {
    const line = String(chunk).trim();
    if (line) logger.info(baseLogFields({ route: 'MEDIAMTX_STDOUT' }), `[mediamtx] ${line}`);
  });
  proc.stderr.on('data', (chunk) => {
    const line = String(chunk).trim();
    if (line) logger.warn(baseLogFields({ route: 'MEDIAMTX_STDERR' }), `[mediamtx] ${line}`);
  });
  proc.on('exit', (code, signal) => {
    logger.warn(
      baseLogFields({
        route: 'MEDIAMTX_EXIT',
        status: 200,
        error: null,
        code,
        signal,
      }),
      `[mediamtx] exited code=${code} signal=${signal}`,
    );
    if (child === proc) {
      child = null;
      spawnedByUs = false;
    }
  });
  proc.on('error', (err) => {
    logger.error(
      baseLogFields({
        route: 'MEDIAMTX_ERROR',
        error: err && err.message ? err.message : 'mediamtx_spawn_error',
      }),
      '[mediamtx] failed to spawn',
    );
  });
  child = proc;
  spawnedByUs = true;
  return proc;
}

async function ensureProcess() {
  if (!isEnabled()) return { ok: false, reason: 'disabled' };
  if (starting) return starting;

  starting = (async () => {
    try {
      await pingApi();
      return { ok: true, alreadyRunning: true, spawnedByUs: false };
    } catch {
      // start our process
    }

    if (child && child.exitCode == null) {
      await waitUntilReady();
      return { ok: true, alreadyRunning: true, spawnedByUs };
    }

    spawnProcess();
    await waitUntilReady();
    return { ok: true, alreadyRunning: false, spawnedByUs: true };
  })().finally(() => {
    starting = null;
  });

  return starting;
}

async function listPaths(timeoutMs = REQUEST_TIMEOUT_MS) {
  const { json } = await requestJson('GET', '/v3/paths/list?page=0&itemsPerPage=1000', null, timeoutMs);
  return json || { items: [] };
}

async function getPathConfig(pathName) {
  try {
    const { json } = await requestJson('GET', `/v3/config/paths/get/${encodeURIComponent(pathName)}`);
    return json;
  } catch (err) {
    if (err && err.status === 404) return null;
    throw err;
  }
}

async function getPath(pathName) {
  try {
    const { json } = await requestJson('GET', `/v3/paths/get/${encodeURIComponent(pathName)}`);
    return json;
  } catch (err) {
    if (err && err.status === 404) return null;
    throw err;
  }
}

function isPathReady(pathInfo) {
  if (!pathInfo || typeof pathInfo !== 'object') return false;
  if (pathInfo.ready === true) return true;
  return Array.isArray(pathInfo.tracks) && pathInfo.tracks.length > 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll MediaMTX until the path has a live source, isCancelled() is true, or timeoutMs elapses.
 * @returns {Promise<object|null>}
 */
async function waitUntilPathReady(pathName, { isCancelled, intervalMs = 1000, timeoutMs } = {}) {
  const deadline = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Date.now() + timeoutMs : null;
  while (true) {
    if (isCancelled && isCancelled()) break;
    if (deadline != null && Date.now() >= deadline) return null;
    try {
      const pathInfo = await getPath(pathName);
      if (isPathReady(pathInfo)) return pathInfo;
    } catch (err) {
      logger.warn(
        baseLogFields({
          route: 'MEDIAMTX_PATH_READY_POLL',
          error: err && err.message ? err.message : 'path_ready_poll_failed',
        }),
        `[mediamtx] wait ready failed for ${pathName}`,
      );
    }
    await sleep(intervalMs);
    if (isCancelled && isCancelled()) break;
    if (deadline != null && Date.now() >= deadline) return null;
  }
  return null;
}

async function addOrPatchPath(pathName, conf) {
  const existing = await getPathConfig(pathName);
  if (!existing) {
    await requestJson('POST', `/v3/config/paths/add/${encodeURIComponent(pathName)}`, conf);
    return { created: true };
  }
  await requestJson('PATCH', `/v3/config/paths/patch/${encodeURIComponent(pathName)}`, conf);
  return { created: false };
}

async function deletePath(pathName) {
  try {
    await requestJson('DELETE', `/v3/config/paths/delete/${encodeURIComponent(pathName)}`);
    return { deleted: true };
  } catch (err) {
    if (err && err.status === 404) return { deleted: false, reason: 'not_found' };
    throw err;
  }
}

async function getMetricsText(timeoutMs = REQUEST_TIMEOUT_MS) {
  return requestText(metricsUrl(), timeoutMs);
}

function getProcessStatus() {
  return {
    enabled: isEnabled(),
    processRunning: Boolean(child && child.exitCode == null),
    spawnedByUs,
    apiUrl: apiBaseUrl(),
    metricsUrl: metricsUrl(),
    webrtcPort: webrtcPort(),
    webrtcPublicBase: webrtcPublicBase(),
    files: resolveMediaMtxFiles(),
  };
}

async function stopProcess() {
  const proc = child;
  child = null;
  const weSpawned = spawnedByUs;
  spawnedByUs = false;
  if (!proc || proc.exitCode != null || !weSpawned) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        if (proc.exitCode == null) proc.kill();
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

module.exports = {
  isEnabled,
  apiBaseUrl,
  webrtcPort,
  webrtcPublicBase,
  recordingsRoot,
  mediaMtxPathName,
  whepPlayUrl,
  recordingSegmentDir,
  recordingRecordPath,
  resolveMediaMtxFiles,
  ensureProcess,
  waitUntilReady,
  pingApi,
  listPaths,
  getPathConfig,
  getPath,
  isPathReady,
  waitUntilPathReady,
  addOrPatchPath,
  deletePath,
  getMetricsText,
  getProcessStatus,
  stopProcess,
};
