'use strict';

const fs = require('fs');
const path = require('path');
const { logger, baseLogFields } = require('../../core/logger');
const { resolveTaskVideoOutput, sanitizeSceneKey } = require('../scene/sceneStorage');
const mediaMtx = require('./mediaMtx');
const {
  waitForSegments,
  muxSegmentsToMp4,
  removeSegmentDir,
  shouldDeleteSegmentDir,
} = require('./mediaMtxRecordMux');

// key: `${serialNumber}::${camera}` → { rtspUrl, pathName, playUrl, camera }
const streams = new Map();
// key: `${serialNumber}::${camera}::${taskId}` → recording state
const taskRecordings = new Map();

function normalizeCamera(camera) {
  return camera === 'infrared' ? 'infrared' : 'visible';
}

function parseRecordingKey(recordingKey) {
  const parts = String(recordingKey || '').split('::');
  if (parts.length >= 3) {
    const taskId = parts[parts.length - 1];
    const camera = normalizeCamera(parts[parts.length - 2]);
    const serialNumber = parts.slice(0, -2).join('::');
    if (!serialNumber || !taskId) return null;
    return { serialNumber, camera, taskId };
  }
  if (parts.length === 2 && parts[0] && parts[1]) {
    return { serialNumber: parts[0], camera: 'visible', taskId: parts[1] };
  }
  return null;
}

function streamKeyOf(serialNumber, camera = 'visible') {
  const key = String(serialNumber || '').trim();
  if (!key) return '';
  return `${key}::${normalizeCamera(camera)}`;
}

function recordingKeyOf(serialNumber, taskId, camera = 'visible') {
  const key = String(serialNumber || '').trim();
  if (!key || !taskId) return '';
  return `${key}::${normalizeCamera(camera)}::${taskId}`;
}

function pathConfForRtsp(rtspUrl, extra = {}) {
  return {
    source: rtspUrl,
    sourceOnDemand: false,
    rtspTransport: 'tcp',
    recordFormat: 'mpegts',
    recordDeleteAfter: '0s',
    ...extra,
  };
}

/**
 * Ensure MediaMTX is pulling this UAV RTSP once, and return the WHEP play URL.
 * Path name is SN-stable; RTSP source still follows the current UAV IP.
 * @param {{ serialNumber: string, rtspUrl: string, camera?: 'visible'|'infrared' }} params
 * @returns {Promise<string|null>}
 */
async function ensureStreamForUav({ serialNumber, rtspUrl, camera = 'visible' }) {
  const sn = String(serialNumber || '').trim();
  const normalizedCamera = normalizeCamera(camera);
  const key = streamKeyOf(sn, normalizedCamera);
  const pathName = mediaMtx.mediaMtxPathName(sn, normalizedCamera);
  if (!key || !pathName || !rtspUrl) return null;
  const playUrl = mediaMtx.whepPlayUrl(pathName);
  streams.set(key, { rtspUrl, pathName, playUrl, camera: normalizedCamera });

  if (!mediaMtx.isEnabled()) return playUrl;

  try {
    await mediaMtx.ensureProcess();
    const recording = [...taskRecordings.values()].find((rec) => rec.pathName === pathName && !rec.stopping);
    await mediaMtx.addOrPatchPath(
      pathName,
      pathConfForRtsp(
        rtspUrl,
        recording
          ? {
              record: true,
              recordPath: mediaMtx.recordingRecordPath(pathName, recording.taskId),
            }
          : { record: false },
      ),
    );
  } catch (err) {
    logger.error(
      baseLogFields({
        uavKey: sn,
        route: 'MEDIAMTX_PATH_ENSURE',
        error: err && err.message ? err.message : 'mediamtx_path_ensure_failed',
      }),
      `[video] failed to ensure MediaMTX path ${pathName} from ${rtspUrl}`,
    );
  }

  return playUrl;
}

function playUrlForUav(serialNumber, camera = 'visible') {
  const pathName = mediaMtx.mediaMtxPathName(serialNumber, normalizeCamera(camera));
  return pathName ? mediaMtx.whepPlayUrl(pathName) : '';
}

function resolveStreamReadyTimeoutMs(timeoutMs) {
  if (timeoutMs !== undefined) return timeoutMs;
  const raw = process.env.VIDEO_STREAM_READY_TIMEOUT_MS;
  if (raw == null || String(raw).trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

/**
 * Poll MediaMTX until the UAV path has a live source — shared by live stream activation and recording.
 * Default: no timeout (wait until ready, cancelled, or optional VIDEO_STREAM_READY_TIMEOUT_MS).
 * When MediaMTX is disabled, returns { ok: false, reason: 'disabled' } without waiting.
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function waitForUavMediaMtxPathReady({
  serialNumber,
  camera = 'visible',
  isCancelled,
  timeoutMs,
  intervalMs = 1000,
} = {}) {
  if (!mediaMtx.isEnabled()) return { ok: false, reason: 'disabled' };
  const pathName = mediaMtx.mediaMtxPathName(serialNumber, normalizeCamera(camera));
  if (!pathName) return { ok: false, reason: 'missing_serial_number' };
  const effectiveTimeoutMs = resolveStreamReadyTimeoutMs(timeoutMs);
  const pathInfo = await mediaMtx.waitUntilPathReady(pathName, {
    timeoutMs: effectiveTimeoutMs,
    isCancelled,
    intervalMs,
  });
  if (pathInfo) return { ok: true };
  if (isCancelled && isCancelled()) return { ok: false, reason: 'cancelled' };
  if (effectiveTimeoutMs != null) return { ok: false, reason: 'timeout' };
  return { ok: false, reason: 'stream_not_ready' };
}

async function waitUntilUavStreamReady(params) {
  return waitForUavMediaMtxPathReady(params);
}

async function getVideoStreamSubsystemStatus() {
  const proc = mediaMtx.getProcessStatus();
  let apiReady = false;
  let pathCount = 0;
  let metricsOk = false;
  if (proc.enabled) {
    try {
      const listed = await mediaMtx.listPaths(600);
      apiReady = true;
      pathCount = Array.isArray(listed.items) ? listed.items.length : Number(listed.itemCount) || 0;
    } catch {
      apiReady = false;
    }
    try {
      await mediaMtx.getMetricsText(600);
      metricsOk = true;
    } catch {
      metricsOk = false;
    }
  }
  return {
    backend: 'mediamtx',
    enabled: proc.enabled,
    processRunning: proc.processRunning,
    spawnedByUs: proc.spawnedByUs,
    apiReady,
    metricsOk,
    apiUrl: proc.apiUrl,
    webrtcPort: proc.webrtcPort,
    webrtcPublicBase: proc.webrtcPublicBase,
    pathCount,
    activeStreams: streams.size,
    activeRecordings: taskRecordings.size,
  };
}

async function ensureRecordingForTask({ serialNumber, taskId, rtspUrl, sceneKey, camera = 'visible' }) {
  const key = String(serialNumber || '').trim();
  const normalizedCamera = normalizeCamera(camera);
  if (!key || !taskId || !rtspUrl || !sceneKey) return null;
  if (!mediaMtx.isEnabled()) return null;
  const recordingKey = recordingKeyOf(key, taskId, normalizedCamera);
  const existing = taskRecordings.get(recordingKey);
  if (existing && !existing.stopping) {
    return {
      filePath: existing.filePath,
      startedAt: existing.startedAt,
      rtspUrl: existing.rtspUrl,
      sceneKey: existing.sceneKey,
      alreadyRunning: true,
    };
  }

  const startedAt = new Date().toISOString();
  const safeSceneKey = sanitizeSceneKey(sceneKey);
  const output = resolveTaskVideoOutput(safeSceneKey, taskId, normalizedCamera);
  fs.mkdirSync(output.taskDir, { recursive: true });
  const filePath = path.join(output.taskDir, output.videoFileName);
  const pathName = mediaMtx.mediaMtxPathName(key, normalizedCamera);
  if (!pathName) return null;
  const segmentDir = mediaMtx.recordingSegmentDir(pathName, taskId);
  fs.mkdirSync(segmentDir, { recursive: true });

  const rec = {
    pathName,
    taskId,
    segmentDir,
    filePath,
    startedAt,
    rtspUrl,
    sceneKey: safeSceneKey,
    camera: normalizedCamera,
    stopping: false,
    armed: false,
  };
  taskRecordings.set(recordingKey, rec);

  try {
    await mediaMtx.ensureProcess();
    await mediaMtx.addOrPatchPath(pathName, pathConfForRtsp(rtspUrl, { record: false }));
    logger.info(
      baseLogFields({
        uavKey: key,
        taskId,
        route: 'VIDEO_RECORD_WAIT_READY',
        status: 100,
        error: null,
      }),
      `[video] waiting for MediaMTX path ready before recording ${recordingKey}`,
    );
    const ready = await waitForUavMediaMtxPathReady({
      serialNumber: key,
      camera: normalizedCamera,
      isCancelled: () => rec.stopping || taskRecordings.get(recordingKey) !== rec,
    });
    if (!ready.ok || rec.stopping || taskRecordings.get(recordingKey) !== rec) {
      return null;
    }
    const armedAt = new Date().toISOString();
    await mediaMtx.addOrPatchPath(
      pathName,
      pathConfForRtsp(rtspUrl, {
        record: true,
        recordPath: mediaMtx.recordingRecordPath(pathName, taskId),
        recordFormat: 'mpegts',
        recordDeleteAfter: '0s',
      }),
    );
    rec.armed = true;
    rec.startedAt = armedAt;
  } catch (err) {
    if (taskRecordings.get(recordingKey) === rec) {
      taskRecordings.delete(recordingKey);
    }
    logger.error(
      baseLogFields({
        uavKey: key,
        taskId,
        route: 'VIDEO_RECORD_START',
        error: err && err.message ? err.message : 'video_record_start_failed',
        output: filePath,
      }),
      `[video] failed to start MediaMTX recording ${recordingKey}`,
    );
    return null;
  }

  logger.info(
    baseLogFields({
      uavKey: key,
      taskId,
      route: 'VIDEO_RECORD_START',
      status: 200,
      error: null,
      output: filePath,
      segmentDir,
    }),
    `[video] start task recording ${recordingKey} -> ${filePath}`,
  );

  return { filePath, startedAt: rec.startedAt, rtspUrl, sceneKey: safeSceneKey, alreadyRunning: false };
}

async function stopRecordingForTask({ serialNumber, taskId, reason, camera = 'visible' }) {
  const key = String(serialNumber || '').trim();
  const normalizedCamera = normalizeCamera(camera);
  if (!key || !taskId) return { stopped: false, reason: 'missing_fields' };
  const recordingKey = recordingKeyOf(key, taskId, normalizedCamera);
  const rec = taskRecordings.get(recordingKey);
  if (!rec) return { stopped: false, reason: 'not_found' };
  if (rec.stopping) {
    return {
      stopped: true,
      filePath: rec.filePath,
      startedAt: rec.startedAt,
      stoppedAt: new Date().toISOString(),
      reason: reason || null,
      alreadyStopping: true,
    };
  }

  rec.stopping = true;
  if (!rec.armed) {
    taskRecordings.delete(recordingKey);
    return {
      stopped: true,
      filePath: rec.filePath,
      startedAt: rec.startedAt,
      stoppedAt: new Date().toISOString(),
      reason: reason || 'stopped_before_ready',
      muxed: false,
    };
  }
  try {
    if (mediaMtx.isEnabled()) {
      await mediaMtx.addOrPatchPath(
        rec.pathName,
        pathConfForRtsp(rec.rtspUrl, { record: false }),
      );
    }
  } catch (err) {
    logger.warn(
      baseLogFields({
        uavKey: key,
        taskId,
        route: 'VIDEO_RECORD_STOP',
        error: err && err.message ? err.message : 'record_patch_failed',
      }),
      `[video] MediaMTX record=false failed for ${recordingKey}`,
    );
  }

  const files = await waitForSegments(rec.segmentDir);
  let muxResult = { ok: false, reason: 'no_segments' };
  if (files.length) {
    muxResult = await muxSegmentsToMp4(rec.segmentDir, rec.filePath);
  }
  if (shouldDeleteSegmentDir(muxResult)) {
    await removeSegmentDir(rec.segmentDir);
  }

  taskRecordings.delete(recordingKey);
  const stoppedAt = new Date().toISOString();
  logger.info(
    baseLogFields({
      uavKey: key,
      taskId,
      route: 'VIDEO_RECORD_STOP',
      status: 200,
      error: muxResult.ok ? null : muxResult.reason || muxResult.error || null,
      reason: reason || null,
      output: rec.filePath,
      method: muxResult.method || null,
      segmentCount: muxResult.segmentCount || files.length,
    }),
    `[video] stop task recording ${recordingKey}`,
  );

  return {
    stopped: true,
    filePath: rec.filePath,
    startedAt: rec.startedAt,
    stoppedAt,
    reason: reason || null,
    muxed: Boolean(muxResult.ok),
  };
}

async function stopAllRecordings() {
  const keys = [...taskRecordings.keys()];
  await Promise.all(
    keys.map((recordingKey) => {
      const parsed = parseRecordingKey(recordingKey);
      if (!parsed) return Promise.resolve({ stopped: false, reason: 'invalid_key' });
      return stopRecordingForTask({
        serialNumber: parsed.serialNumber,
        taskId: parsed.taskId,
        camera: parsed.camera,
        reason: 'shutdown',
      });
    }),
  );
}

async function stopRecordingsForUav({ serialNumber, reason = 'uav_removed' } = {}) {
  const targetKey = String(serialNumber || '').trim();
  if (!targetKey) return { stopped: 0 };
  const keys = [...taskRecordings.keys()].filter((recordingKey) => {
    const parsed = parseRecordingKey(recordingKey);
    return parsed && parsed.serialNumber === targetKey;
  });
  await Promise.all(
    keys.map((recordingKey) => {
      const parsed = parseRecordingKey(recordingKey);
      if (!parsed) return Promise.resolve({ stopped: false, reason: 'invalid_key' });
      return stopRecordingForTask({
        serialNumber: parsed.serialNumber,
        taskId: parsed.taskId,
        camera: parsed.camera,
        reason,
      });
    }),
  );
  return { stopped: keys.length };
}

async function stopLiveStreamForUav({ serialNumber } = {}) {
  const sn = String(serialNumber || '').trim();
  if (!sn) return { stopped: false };
  const keys = [...streams.keys()].filter((key) => key === streamKeyOf(sn, 'visible') || key === streamKeyOf(sn, 'infrared'));
  if (!keys.length) return { stopped: false };
  await Promise.all(
    keys.map(async (key) => {
      const stream = streams.get(key);
      streams.delete(key);
      if (!stream) return;
      try {
        if (mediaMtx.isEnabled()) {
          await mediaMtx.deletePath(stream.pathName);
        }
      } catch (err) {
        logger.warn(
          baseLogFields({
            uavKey: sn,
            route: 'MEDIAMTX_PATH_DELETE',
            error: err && err.message ? err.message : 'path_delete_failed',
          }),
          `[video] failed to delete MediaMTX path ${stream.pathName}`,
        );
      }
    }),
  );
  return { stopped: true };
}

async function stopAllLiveStreams() {
  const serials = new Set(
    [...streams.keys()].map((key) => String(key).split('::')[0]).filter(Boolean),
  );
  await Promise.all([...serials].map((sn) => stopLiveStreamForUav({ serialNumber: sn })));
}

async function startVideoStreamBackend() {
  if (!mediaMtx.isEnabled()) {
    logger.info(baseLogFields({ route: 'MEDIAMTX_SKIP', status: 200 }), '[video] MediaMTX disabled');
    return { ok: false, reason: 'disabled' };
  }
  try {
    const result = await mediaMtx.ensureProcess();
    logger.info(
      baseLogFields({
        route: 'MEDIAMTX_READY',
        status: 200,
        error: null,
        spawnedByUs: result.spawnedByUs,
        alreadyRunning: result.alreadyRunning,
      }),
      '[video] MediaMTX ready',
    );
    return result;
  } catch (err) {
    logger.error(
      baseLogFields({
        route: 'MEDIAMTX_READY',
        error: err && err.message ? err.message : 'mediamtx_start_failed',
      }),
      '[video] MediaMTX not available; live video will be degraded',
    );
    return { ok: false, reason: err && err.message ? err.message : 'start_failed' };
  }
}

async function stopVideoStreamServer() {
  await stopAllLiveStreams();
  await mediaMtx.stopProcess();
}

module.exports = {
  ensureStreamForUav,
  playUrlForUav,
  waitUntilUavStreamReady,
  waitForUavMediaMtxPathReady,
  ensureRecordingForTask,
  stopRecordingForTask,
  stopRecordingsForUav,
  stopAllRecordings,
  stopLiveStreamForUav,
  stopAllLiveStreams,
  startVideoStreamBackend,
  stopVideoStreamServer,
  getVideoStreamSubsystemStatus,
};
