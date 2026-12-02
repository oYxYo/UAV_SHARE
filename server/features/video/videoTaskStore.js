/**
 * 任务视频流历史：按 UAV（ip:port）+ taskId 持久化，支持巡检与建图任务回查。
 * 目录：server/data/task-videos/
 */
const fs = require('fs');
const path = require('path');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir } = require('../../runtimePaths');
const DATA_DIR = path.join(runtimeDir, 'data', 'task-videos');

/** @type {Map<string, Map<string, any>>} key -> (taskId -> latestRecord) */
const byUavTask = new Map();
/** @type {Map<string, Map<string, string>>} key -> (videoTaskId -> taskId) */
const byVideoTask = new Map();

/** @param {string} serialNumber uavKey 语义为 SN（PP-MMMM-YYMM-NNNNNN-C） */
function uavKey(serialNumber) {
  return String(serialNumber || '').trim();
}

function uavKeyToFilename(key) {
  return Buffer.from(key, 'utf8').toString('base64url') + '.jsonl';
}

function filenameToUavKey(filename) {
  if (!filename.endsWith('.jsonl')) return null;
  try {
    return Buffer.from(filename.slice(0, -'.jsonl'.length), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function appendLine(key, lineObj) {
  try {
    ensureDataDir();
    const line = JSON.stringify({ ...lineObj, serverReceivedAt: new Date().toISOString() });
    fs.appendFileSync(path.join(DATA_DIR, uavKeyToFilename(key)), line + '\n', 'utf8');
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: key,
        route: 'TASK_VIDEO_APPEND',
        error: e && e.message ? e.message : 'task_video_append_failed',
      }),
      'videoTaskStore: append failed',
    );
  }
}

function upsertRecord(key, taskId, partial) {
  if (!key || !taskId) return null;
  let byTask = byUavTask.get(key);
  if (!byTask) {
    byTask = new Map();
    byUavTask.set(key, byTask);
  }
  const prev = byTask.get(taskId) || {};
  const next = {
    ...prev,
    taskId,
    videoTaskId:
      typeof partial.videoTaskId === 'string' && partial.videoTaskId
        ? partial.videoTaskId
        : prev.videoTaskId || null,
    source: typeof partial.source === 'string' ? partial.source : prev.source || null,
    status: typeof partial.status === 'string' ? partial.status : prev.status || 'requested',
    requestedAt:
      typeof partial.requestedAt === 'string'
        ? partial.requestedAt
        : prev.requestedAt || new Date().toISOString(),
    updatedAt:
      typeof partial.updatedAt === 'string' ? partial.updatedAt : prev.updatedAt || new Date().toISOString(),
    URL:
      typeof partial.URL === 'string'
        ? partial.URL
        : partial.URL === null
          ? null
          : prev.URL || null,
    rtspUrl:
      typeof partial.rtspUrl === 'string'
        ? partial.rtspUrl
        : partial.rtspUrl === null
          ? null
          : prev.rtspUrl || null,
    video_stream_type:
      typeof partial.video_stream_type === 'string'
        ? partial.video_stream_type
        : prev.video_stream_type || null,
    lastResponseTaskId:
      typeof partial.lastResponseTaskId === 'string'
        ? partial.lastResponseTaskId
        : prev.lastResponseTaskId || null,
    streamStatus:
      typeof partial.streamStatus === 'string'
        ? partial.streamStatus
        : prev.streamStatus || null,
    urlIssuedAt:
      typeof partial.urlIssuedAt === 'string'
        ? partial.urlIssuedAt
        : partial.urlIssuedAt === null
          ? null
          : prev.urlIssuedAt || null,
    streamReadyAt:
      typeof partial.streamReadyAt === 'string'
        ? partial.streamReadyAt
        : partial.streamReadyAt === null
          ? null
          : prev.streamReadyAt || null,
    streamError:
      typeof partial.streamError === 'string'
        ? partial.streamError
        : partial.streamError === null
          ? null
          : prev.streamError || null,
    recordingStatus:
      typeof partial.recordingStatus === 'string'
        ? partial.recordingStatus
        : prev.recordingStatus || null,
    recordingFile:
      typeof partial.recordingFile === 'string'
        ? partial.recordingFile
        : partial.recordingFile === null
          ? null
          : prev.recordingFile || null,
    recordingStartedAt:
      typeof partial.recordingStartedAt === 'string'
        ? partial.recordingStartedAt
        : partial.recordingStartedAt === null
          ? null
          : prev.recordingStartedAt || null,
    recordingStoppedAt:
      typeof partial.recordingStoppedAt === 'string'
        ? partial.recordingStoppedAt
        : partial.recordingStoppedAt === null
          ? null
          : prev.recordingStoppedAt || null,
    recordingStopReason:
      typeof partial.recordingStopReason === 'string'
        ? partial.recordingStopReason
        : partial.recordingStopReason === null
          ? null
          : prev.recordingStopReason || null,
    cameras:
      partial.cameras && typeof partial.cameras === 'object'
        ? partial.cameras
        : prev.cameras || null,
  };
  byTask.set(taskId, next);

  if (next.videoTaskId) {
    let byVideo = byVideoTask.get(key);
    if (!byVideo) {
      byVideo = new Map();
      byVideoTask.set(key, byVideo);
    }
    byVideo.set(next.videoTaskId, taskId);
  }
  return next;
}

function rehydrateTaskVideoStoreFromDisk() {
  if (!fs.existsSync(DATA_DIR)) return;
  let files;
  try {
    files = fs.readdirSync(DATA_DIR);
  } catch (e) {
    logger.error(
      baseLogFields({
        route: 'TASK_VIDEO_REHYDRATE',
        error: e && e.message ? e.message : 'task_video_readdir_failed',
      }),
      'videoTaskStore: readdir failed',
    );
    return;
  }
  for (const name of files) {
    if (!name.endsWith('.jsonl')) continue;
    const key = filenameToUavKey(name);
    if (!key) continue;
    const fp = path.join(DATA_DIR, name);
    let text;
    try {
      text = fs.readFileSync(fp, 'utf8');
    } catch (e) {
      logger.error(
        baseLogFields({
          route: 'TASK_VIDEO_REHYDRATE',
          error: e && e.message ? e.message : 'task_video_read_failed',
          file: fp,
        }),
        'videoTaskStore: read failed',
      );
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const o = JSON.parse(trimmed);
        const taskId = typeof o.taskId === 'string' ? o.taskId : '';
        if (!taskId) continue;
        upsertRecord(key, taskId, o);
      } catch {
        // skip bad line
      }
    }
  }
}

function recordTaskVideoRequested(key, payload) {
  const taskId = typeof payload?.taskId === 'string' ? payload.taskId : '';
  if (!key || !taskId) return;
  const next = upsertRecord(key, taskId, {
    videoTaskId: typeof payload.videoTaskId === 'string' ? payload.videoTaskId : null,
    source: typeof payload.source === 'string' ? payload.source : null,
    status: 'requested',
    requestedAt:
      typeof payload.requestedAt === 'string' && payload.requestedAt ? payload.requestedAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  if (next) appendLine(key, { type: 'task_video_requested', key, ...next });
}

function recordTaskVideoStreamState(key, payload) {
  const taskId = typeof payload?.taskId === 'string' ? payload.taskId : '';
  if (!key || !taskId) return;
  const camera = payload.camera === 'infrared' ? 'infrared' : 'visible';
  const streamStatus =
    typeof payload.streamStatus === 'string'
      ? payload.streamStatus
      : typeof payload.status === 'string'
        ? payload.status
        : 'connecting';
  const updatedAt = typeof payload.updatedAt === 'string' ? payload.updatedAt : new Date().toISOString();
  const cameraState = {
    URL: typeof payload.URL === 'string' ? payload.URL : null,
    rtspUrl: typeof payload.rtspUrl === 'string' ? payload.rtspUrl : null,
    video_stream_type: typeof payload.video_stream_type === 'string' ? payload.video_stream_type : null,
    streamStatus,
    urlIssuedAt: typeof payload.urlIssuedAt === 'string' ? payload.urlIssuedAt : null,
    streamReadyAt: streamStatus === 'ready' ? updatedAt : null,
    streamError: streamStatus === 'failed' ? payload.streamError || 'stream_not_ready' : null,
  };
  const prev = getTaskVideo(key, taskId) || {};
  const cameras = {
    ...(prev.cameras && typeof prev.cameras === 'object' ? prev.cameras : {}),
    [camera]: cameraState,
  };
  if (camera === 'infrared') {
    const next = upsertRecord(key, taskId, { cameras, updatedAt });
    if (next) appendLine(key, { type: 'task_video_stream', key, camera, ...next });
    return next;
  }
  const next = upsertRecord(key, taskId, {
    cameras,
    videoTaskId: typeof payload.videoTaskId === 'string' ? payload.videoTaskId : null,
    status: streamStatus,
    streamStatus,
    URL: typeof payload.URL === 'string' ? payload.URL : undefined,
    rtspUrl: typeof payload.rtspUrl === 'string' ? payload.rtspUrl : undefined,
    video_stream_type: typeof payload.video_stream_type === 'string' ? payload.video_stream_type : undefined,
    lastResponseTaskId: typeof payload.lastResponseTaskId === 'string' ? payload.lastResponseTaskId : undefined,
    urlIssuedAt: typeof payload.urlIssuedAt === 'string' ? payload.urlIssuedAt : undefined,
    streamReadyAt:
      streamStatus === 'ready'
        ? typeof payload.streamReadyAt === 'string'
          ? payload.streamReadyAt
          : updatedAt
        : payload.streamReadyAt === null
          ? null
          : undefined,
    streamError:
      streamStatus === 'failed'
        ? typeof payload.streamError === 'string'
          ? payload.streamError
          : 'stream_not_ready'
        : streamStatus === 'ready' || streamStatus === 'connecting'
          ? null
          : undefined,
    updatedAt,
  });
  if (next) appendLine(key, { type: 'task_video_stream', key, ...next });
  return next;
}

function recordTaskVideoReady(key, payload) {
  return recordTaskVideoStreamState(key, {
    ...payload,
    streamStatus: 'ready',
    status: 'ready',
  });
}

function recordTaskVideoRecordingState(key, payload) {
  const taskId = typeof payload?.taskId === 'string' ? payload.taskId : '';
  if (!key || !taskId) return;
  const camera = payload.camera === 'infrared' ? 'infrared' : 'visible';
  const recordingState = {
    recordingStatus: typeof payload.recordingStatus === 'string' ? payload.recordingStatus : null,
    recordingFile: typeof payload.recordingFile === 'string' ? payload.recordingFile : null,
    recordingStartedAt: typeof payload.recordingStartedAt === 'string' ? payload.recordingStartedAt : null,
    recordingStoppedAt: typeof payload.recordingStoppedAt === 'string' ? payload.recordingStoppedAt : null,
    recordingStopReason: typeof payload.recordingStopReason === 'string' ? payload.recordingStopReason : null,
  };
  const prev = getTaskVideo(key, taskId) || {};
  const cameras = {
    ...(prev.cameras && typeof prev.cameras === 'object' ? prev.cameras : {}),
    [camera]: {
      ...(prev.cameras && prev.cameras[camera] ? prev.cameras[camera] : {}),
      ...recordingState,
    },
  };
  const updatedAt = typeof payload.updatedAt === 'string' ? payload.updatedAt : new Date().toISOString();
  const next = upsertRecord(
    key,
    taskId,
    camera === 'infrared'
      ? { cameras, updatedAt }
      : { ...recordingState, cameras, updatedAt },
  );
  if (next) appendLine(key, { type: 'task_video_recording', key, ...next });
}

function getTaskVideo(key, taskId) {
  const byTask = byUavTask.get(key);
  if (!byTask) return null;
  return byTask.get(taskId) || null;
}

function resolveTaskIdByVideoTaskId(key, videoTaskId) {
  const byVideo = byVideoTask.get(key);
  if (!byVideo) return null;
  return byVideo.get(videoTaskId) || null;
}

function resetTaskVideoStoreForTests() {
  byUavTask.clear();
  byVideoTask.clear();
}

/**
 * 删除某 UAV 的任务录像索引（内存 + JSONL），不删除磁盘上的 mp4 归档文件。
 * @param {string} key
 * @returns {{ removed: number }}
 */
function removeTaskVideosForUavKey(key) {
  const uav = String(key || '').trim();
  if (!uav) return { removed: 0 };
  const byTask = byUavTask.get(uav);
  const removed = byTask ? byTask.size : 0;
  byUavTask.delete(uav);
  byVideoTask.delete(uav);
  const fp = path.join(DATA_DIR, uavKeyToFilename(uav));
  try {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: uav,
        route: 'TASK_VIDEO_REMOVE',
        error: e && e.message ? e.message : 'task_video_remove_failed',
      }),
      'videoTaskStore: remove failed',
    );
  }
  return { removed };
}

module.exports = {
  uavKey,
  rehydrateTaskVideoStoreFromDisk,
  recordTaskVideoRequested,
  recordTaskVideoReady,
  recordTaskVideoStreamState,
  recordTaskVideoRecordingState,
  getTaskVideo,
  resolveTaskIdByVideoTaskId,
  resetTaskVideoStoreForTests,
  removeTaskVideosForUavKey,
};
