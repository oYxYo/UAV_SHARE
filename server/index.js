const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const WebSocket = require('ws');
const { runtimeDir } = require('./runtimePaths');
const { logger, baseLogFields } = require('./core/logger');
const { normalizeSerialNumber } = require('./features/uav/uavSerial');
const { createUavConnectionManager } = require('./features/uav/uavConnectionManager');
const {
  loadUavTlsConfig,
  loadBrowserTlsOptions,
  collectLocalCertExpiryWarnings,
  normalizeSecureMode,
} = require('./features/uav/uavTls');
const { createUavAlertManager } = require('./features/uav/uavAlertManager');
const { createCommandAckTracker } = require('./features/uav/commandAckTracker');
const {
  assertRtkConfigPreconditions,
  newRtkConfigTaskId,
  parseRtkConfigBody,
  rtkConfigLogParams,
} = require('./features/uav/rtkConfig');
const { createTaskOrchestrator } = require('./features/task/taskOrchestrator');
const { isResultProcess, isTerminalTaskStatus, taskStatusFromResultProcess } = require('./features/task/taskStatus');
const { createPointcloudPipeline } = require('./features/pointcloud/pointcloudPipeline');
const { BleProvisionManager } = require('./features/ble/bleProvisionManager');
const { mountBleRoutes } = require('./features/ble/bleRoutes');
const {
  createAuthMiddleware,
  createCorsMiddleware,
  createRequestLogging,
  deriveRoute,
  extractTokenFromRequest,
  normalizeNonEmpty,
  parseCorsOrigins,
} = require('./core/httpMiddleware');
const { mountLocalStorageRoutes } = require('./features/local-storage/localStorageRoutes');
const { requestValidationMiddleware } = require('./core/requestValidation');
const {
  rehydrateInspectTaskStoreFromDisk,
  recordInspectTask,
  listInspectTasks,
  getLatestRunningInspectTaskId,
  removeInspectTasksForUavKey,
  uavKey: inspectTaskUavKey,
} = require('./features/inspection/inspectTaskStore');
const {
  rehydrateTaskVideoStoreFromDisk,
  recordTaskVideoStreamState,
  recordTaskVideoRecordingState,
  getTaskVideo,
  resetTaskVideoStoreForTests,
  removeTaskVideosForUavKey,
  uavKey: taskVideoUavKey,
} = require('./features/video/videoTaskStore');
const {
  ensureStreamForUav,
  waitUntilUavStreamReady,
  ensureRecordingForTask,
  stopRecordingForTask,
  stopRecordingsForUav,
  stopAllRecordings,
  stopLiveStreamForUav,
  startVideoStreamBackend,
  stopVideoStreamServer,
  getVideoStreamSubsystemStatus,
  playUrlForUav,
} = require('./features/video/videoStreamManager');
const {
  mountLibraryRoutes,
  findRouteAssetByName,
  loadRouteJsonForAsset,
  loadTrajectoryJsonForAsset,
} = require('./features/library/libraryRoutes');
const { mountTrajectoryRoutes } = require('./features/trajectory/trajectoryRoutes');
const { mountSceneRoutes } = require('./features/scene/sceneRoutes');
const { streamMp4FileWithRange } = require('./features/video/mp4Stream');
const { cleanupStaleAtomicTmpFiles } = require('./infrastructure/atomicTmpCleanup');
const { recordFlightLogEvent, queryFlightLogEvents, loadTailFromDisk, tailByUavKey, removeFlightLogForUavKey } = require('./features/flight-log/flightLogStore');
const { FLIGHT_LOG_EVENT_TYPES } = require('./features/flight-log/flightLogEventSchema');
const {
  SCENE_ROOT_DIR,
  sanitizeSceneKey,
  normalizeInspectSceneName,
  hasMappingSceneData,
  hasMissionSceneData,
  sceneDir,
  scenePreviewDir,
  sceneInspectTaskDir,
  ensureDir,
  updatePreviewMetaFromMapping,
  reconcileAllSceneMetaAvailability,
  resolveStoredVideoPath,
  visibleVideoDetailFields,
  videoDetailFieldsForDir,
  normalizeVideoCamera,
} = require('./features/scene/sceneStorage');

try {
  // Support .env in both development and packaged runtime directory.
  require('dotenv').config({ path: path.join(runtimeDir, '.env') });
} catch (e) {
  logger.warn(baseLogFields({ route: 'BOOTSTRAP', error: e && e.message ? e.message : 'dotenv_unavailable' }), 'dotenv not available, fallback to system env only');
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

function recordCmdSentFlightLog({ ip, port, serialNumber, taskId, cmdType, params, ts }) {
  const key =
    normalizeSerialNumber(serialNumber) ||
    (ip && port ? getUavKey(findUavStateByEndpoint(ip, port)?.meta || {}) : '') ||
    '';
  if (!key) return null;
  return recordFlightLogEvent({
    uavKey: key,
    type: FLIGHT_LOG_EVENT_TYPES.cmd_sent,
    ts: typeof ts === 'string' ? ts : new Date().toISOString(),
    taskId: typeof taskId === 'string' ? taskId : undefined,
    payload: { cmdType, params: params && typeof params === 'object' ? params : params ?? null },
  });
}

async function checkDiskWritable() {
  const healthDir = path.join(runtimeDir, '.healthcheck');
  const probe = path.join(healthDir, `probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    await fsp.mkdir(healthDir, { recursive: true });
    await fsp.writeFile(probe, 'ok', 'utf-8');
    await fsp.unlink(probe);
    return { writable: true, path: healthDir, error: null };
  } catch (e) {
    return { writable: false, path: healthDir, error: e && e.message ? e.message : 'disk_not_writable' };
  }
}

const app = express();
const HOST = process.env.HOST || '127.0.0.1';
const PORT = parsePositiveInt(process.env.PORT, 3001); // HTTP & WebSocket server port
const CORS_ORIGINS = parseCorsOrigins(process.env.CORS_ORIGINS);
const UPLOAD_MAX_MB = parsePositiveInt(process.env.UPLOAD_MAX_MB, 512);
const AUTH_TOKEN = typeof process.env.AUTH_TOKEN === 'string' ? process.env.AUTH_TOKEN.trim() : '';
const UAV_SECURE_MODE = normalizeSecureMode(process.env.UAV_SECURE_MODE, 'off');
let uavTlsConfig = null;
try {
  uavTlsConfig = loadUavTlsConfig(process.env, { cwd: runtimeDir });
} catch (error) {
  if (UAV_SECURE_MODE === 'tls') {
    logger.error(
      baseLogFields({
        route: 'BOOTSTRAP',
        error: error?.message || error?.code || 'uav_tls_config_failed',
      }),
      'Failed to load UAV mTLS config while UAV_SECURE_MODE=tls',
    );
    throw error;
  }
  logger.warn(
    baseLogFields({
      route: 'BOOTSTRAP',
      error: error?.message || error?.code || 'uav_tls_config_failed',
    }),
    'UAV TLS material unavailable; continuing with UAV_SECURE_MODE=off',
  );
  uavTlsConfig = { mode: 'off', denylist: { serialNumbers: new Set(), certSerials: new Set() } };
}

let browserTls = { enabled: false, cert: null, key: null };
try {
  browserTls = loadBrowserTlsOptions(process.env, { cwd: runtimeDir });
} catch (error) {
  logger.error(
    baseLogFields({
      route: 'BOOTSTRAP',
      error: error?.message || error?.code || 'browser_tls_config_failed',
    }),
    'Failed to load browser HTTPS TLS material',
  );
  throw error;
}

for (const warning of collectLocalCertExpiryWarnings(uavTlsConfig, browserTls)) {
  const level = warning.level === 'error' ? 'error' : 'warn';
  logger[level](
    baseLogFields({
      route: 'CERT_EXPIRY',
      label: warning.label,
      daysLeft: warning.daysLeft,
      threshold: warning.threshold || null,
      error: warning.reason || null,
    }),
    `Certificate expiry warning: ${warning.label} (${warning.daysLeft} days left)`,
  );
}

const { middleware: requestLoggingMiddleware, requestLogFields } = createRequestLogging({
  logger,
  normalizeSerialNumber,
  findUavStateByEndpoint,
  getUavKey,
});

app.use(createCorsMiddleware(CORS_ORIGINS));
app.use(express.json());
app.use(requestLoggingMiddleware);
app.use(createAuthMiddleware(AUTH_TOKEN));
app.use(requestValidationMiddleware);

/** 资源库航线与机载为同一协议坐标系，下发时不再变换坐标。 */
function routeJsonForUav(routeJson) {
  return routeJson;
}

function newRouteTransferTaskId() {
  return `TASK_ROUTE_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
}

function newTrajectoryTransferTaskId() {
  return `TASK_TRAJECTORY_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
}

function newGpsRouteTransferTaskId() {
  return `TASK_GPSROUTE_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
}

/**
 * 向指定 UAV 下发 route_file，并等待 command_ack（cmdType=route_file）。
 * @returns {{ ok: true, taskId: string } | { ok: false, error: string }}
 */
function sendRouteFileToUav({ ip, port, name, routeJson }) {
  if (!ip || !port || !name || !routeJson || typeof routeJson !== 'object') {
    return { ok: false, error: 'missing_fields' };
  }
  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return { ok: false, error: ready.error };
  }
  const { key, state } = ready;
  const taskId = newRouteTransferTaskId();
  const payload = {
    type: 'route_file',
    data: uavOutboundCommandData(state, {
      name: String(name),
      ip: String(state.meta?.ip || ip),
      route: routeJsonForUav(routeJson) || null,
    }),
    taskId,
  };
  try {
    state.socket.send(JSON.stringify(payload));
  } catch (e) {
    logger.warn(
      baseLogFields({
        uavKey: key,
        route: 'WS_SEND_ROUTE_FILE',
        error: e && e.message ? e.message : 'send_route_file_failed',
      }),
      'Failed to send route_file to UAV',
    );
    return { ok: false, error: 'send_failed' };
  }
  scheduleCommandAck({ key, taskId, cmdType: 'route_file', taskKind: 'route' });
  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'route_file',
      params: { name: String(name) },
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }
  return { ok: true, taskId };
}

/**
 * 向指定 UAV 下发 gps_route_file，并等待 command_ack（cmdType=gps_route_file）。
 * @returns {{ ok: true, taskId: string } | { ok: false, error: string }}
 */
function sendGpsRouteFileToUav({ ip, port, name, routeJson }) {
  if (!ip || !port || !name || !routeJson || typeof routeJson !== 'object' || routeJson.routeType !== 'gps') {
    return { ok: false, error: 'missing_fields' };
  }
  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) return { ok: false, error: ready.error };
  const { key, state } = ready;
  const taskId = newGpsRouteTransferTaskId();
  const payload = {
    type: 'gps_route_file',
    data: uavOutboundCommandData(state, {
      name: String(name),
      ip: String(state.meta?.ip || ip),
      timestamp: new Date().toISOString(),
      route: routeJsonForUav(routeJson) || null,
    }),
    taskId,
  };
  try {
    state.socket.send(JSON.stringify(payload));
  } catch (e) {
    logger.warn(
      baseLogFields({
        uavKey: key,
        route: 'WS_SEND_GPS_ROUTE_FILE',
        error: e && e.message ? e.message : 'send_gps_route_file_failed',
      }),
      'Failed to send gps_route_file to UAV',
    );
    return { ok: false, error: 'send_failed' };
  }
  scheduleCommandAck({ key, taskId, cmdType: 'gps_route_file', taskKind: 'route' });
  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'gps_route_file',
      params: { name: String(name) },
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }
  return { ok: true, taskId };
}

async function routeFileIsGps(sceneKey, routeName) {
  if (!routeName) return false;
  const asset = await findRouteAssetByName({ routeName: String(routeName), sceneKey });
  if (!asset) return false;
  if (asset.routeType === 'gps') return true;
  const loaded = await loadRouteJsonForAsset(asset);
  return Boolean(loaded.ok && loaded.routeJson && loaded.routeJson.routeType === 'gps');
}

/**
 * 向指定 UAV 下发 trajectory_file，并等待 command_ack（cmdType=trajectory_file）。
 * @returns {{ ok: true, taskId: string } | { ok: false, error: string }}
 */
function sendTrajectoryFileToUav({ ip, port, name, routeName, trajectoryJson }) {
  if (!ip || !port || !name || !routeName || !trajectoryJson || typeof trajectoryJson !== 'object') {
    return { ok: false, error: 'missing_fields' };
  }
  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return { ok: false, error: ready.error };
  }
  const { key, state } = ready;
  const taskId = newTrajectoryTransferTaskId();
  const payload = {
    type: 'trajectory_file',
    data: uavOutboundCommandData(state, {
      name: String(name),
      routeName: String(routeName),
      ip: String(state.meta?.ip || ip),
      trajectory: trajectoryJson,
    }),
    taskId,
  };
  try {
    state.socket.send(JSON.stringify(payload));
  } catch (e) {
    logger.warn(
      baseLogFields({
        uavKey: key,
        route: 'WS_SEND_TRAJECTORY_FILE',
        error: e && e.message ? e.message : 'send_trajectory_file_failed',
      }),
      'Failed to send trajectory_file to UAV',
    );
    return { ok: false, error: 'send_failed' };
  }
  scheduleCommandAck({ key, taskId, cmdType: 'trajectory_file', taskKind: 'route' });
  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'trajectory_file',
      params: { name: String(name), routeName: String(routeName) },
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }
  return { ok: true, taskId };
}

mountLibraryRoutes(app, { uploadMaxMb: UPLOAD_MAX_MB });
mountTrajectoryRoutes(app, { uploadMaxMb: UPLOAD_MAX_MB });
mountSceneRoutes(app, {
  uploadMaxMb: UPLOAD_MAX_MB,
  onSceneDeleted: (context) => pointcloudPipeline.onSceneDeleted(context),
});

// Availability health check: disk write + subsystem status
app.get('/health', async (req, res) => {
  const disk = await checkDiskWritable();
  const uavConnectionStats = uavConnectionManager.getStats();
  const subsystems = {
    disk: {
      writable: disk.writable,
      path: disk.path,
      error: disk.error,
    },
    websocketGateway: {
      listening: Boolean(server && server.listening),
      connectedClients: clients.size,
    },
    uavConnections: {
      total: uavConnectionStats.total,
      connected: uavConnectionStats.connected,
    },
    videoStreamBridge: await getVideoStreamSubsystemStatus(),
  };
  const available = disk.writable && subsystems.websocketGateway.listening;
  const status = available ? 'ok' : 'degraded';
  const statusCode = available ? 200 : 503;
  logger[available ? 'info' : 'warn']({
    requestId: normalizeNonEmpty(req.requestId),
    uavKey: null,
    taskId: null,
    route: deriveRoute(req),
    status: statusCode,
    error: available ? null : 'health_unavailable',
    subsystems,
  }, 'health_checked');
  res.status(statusCode).json({
    status,
    role: 'uav-server',
    available,
    subsystems,
  });
});

// Serve built web client (Vite) from server/public
const publicDir = path.join(runtimeDir, 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

const server = browserTls.enabled
  ? https.createServer({ cert: browserTls.cert, key: browserTls.key }, app)
  : http.createServer(app);

// 缓存每个 UAV 最近一次视频播放地址，供页面恢复与“结束建图”前后使用
// key: serialNumber (uavKey)
const videoStreamCache = new Map();
const VIDEO_CAMERAS = ['visible', 'infrared'];
const UAV_RTSP_PORT_BY_CAMERA = { visible: 8554, infrared: 8556 };
// key: `${uavKey}::TASK_INSPECT_xxx`, value: { sceneKey, sceneName, routeName, execTime, createdAt }
const inspectTaskSceneStore = new Map();
// 点云存储根目录

/** @param {string} uavKey SN */
function inspectTaskStoreKey(uavKey, taskId) {
  return `${String(uavKey)}::${String(taskId)}`;
}

async function writeInspectTaskDetailFile(meta, patch) {
  if (!meta || !meta.sceneKey || !meta.taskId) return;
  if (!String(meta.taskId).startsWith('TASK_INSPECT_')) return;
  const dir = sceneInspectTaskDir(meta.sceneKey, meta.taskId);
  await ensureDir(dir);
  const fp = path.join(dir, '任务详情.json');
  let cur = {};
  try {
    cur = JSON.parse(await fsp.readFile(fp, 'utf8'));
  } catch {
    cur = {};
  }
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'visibleVideo')) {
    delete next.video;
  }
  await fsp.writeFile(fp, JSON.stringify(next, null, 2), 'utf8');
}

async function pathExists(targetPath) {
  try {
    await fsp.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function findInspectTaskDir(taskId, sceneNameHint) {
  const taskIdStr = String(taskId || '');
  if (!taskIdStr.startsWith('TASK_INSPECT_')) return null;

  const inspectMeta = Array.from(inspectTaskSceneStore.values()).find((x) => x && x.taskId === taskIdStr);
  if (inspectMeta?.sceneKey) {
    const p = sceneInspectTaskDir(inspectMeta.sceneKey, taskIdStr);
    if (await pathExists(p)) return p;
  }

  if (sceneNameHint) {
    const hinted = sceneInspectTaskDir(sanitizeSceneKey(sceneNameHint), taskIdStr);
    if (await pathExists(hinted)) return hinted;
  }

  try {
    const scenes = await fsp.readdir(SCENE_ROOT_DIR);
    for (const sceneFolder of scenes) {
      const candidate = path.join(SCENE_ROOT_DIR, sceneFolder, 'inspect-result', taskIdStr);
      if (await pathExists(candidate)) return candidate;
    }
  } catch {
    // scene root may not exist yet
  }

  return null;
}

async function resolveInspectTaskPcdPath(taskDir) {
  const defaultName = '点云.pcd';
  const detailPath = path.join(taskDir, '任务详情.json');
  let fileName = defaultName;
  if (await pathExists(detailPath)) {
    try {
      const detail = JSON.parse(await fsp.readFile(detailPath, 'utf-8'));
      if (typeof detail.pointcloud === 'string' && detail.pointcloud.trim()) {
        fileName = detail.pointcloud.trim();
      }
    } catch {
      // fall back to default file name
    }
  }
  const resolved = path.join(taskDir, fileName);
  if (await pathExists(resolved)) return resolved;
  if (fileName !== defaultName) {
    const fallback = path.join(taskDir, defaultName);
    if (await pathExists(fallback)) return fallback;
  }
  return null;
}

async function resolveInspectTaskVideoPath(taskDir, camera = 'visible') {
  return resolveStoredVideoPath(taskDir, camera);
}

function isInspectAlbumPngName(name) {
  const base = path.basename(String(name || ''));
  if (!base || base !== String(name || '')) return false;
  if (base === '.' || base === '..') return false;
  return /\.png$/i.test(base);
}

async function resolveInspectTaskAlbumDir(taskDir) {
  const defaultName = '相册';
  const detailPath = path.join(taskDir, '任务详情.json');
  let dirName = defaultName;
  if (await pathExists(detailPath)) {
    try {
      const detail = JSON.parse(await fsp.readFile(detailPath, 'utf-8'));
      if (typeof detail.albumDir === 'string' && detail.albumDir.trim()) {
        dirName = path.basename(detail.albumDir.trim()) || defaultName;
      }
    } catch {
      // fall back to default album dir
    }
  }
  const resolved = path.join(taskDir, dirName);
  if (await pathExists(resolved)) {
    try {
      const st = await fsp.stat(resolved);
      if (st.isDirectory()) return resolved;
    } catch {
      // ignore
    }
  }
  if (dirName !== defaultName) {
    const fallback = path.join(taskDir, defaultName);
    if (await pathExists(fallback)) {
      try {
        const st = await fsp.stat(fallback);
        if (st.isDirectory()) return fallback;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

async function listInspectTaskAlbumPhotos(albumDir) {
  if (!albumDir) return [];
  let names = [];
  try {
    names = await fsp.readdir(albumDir);
  } catch {
    return [];
  }
  const photos = [];
  for (const name of names) {
    if (!isInspectAlbumPngName(name)) continue;
    const fullPath = path.join(albumDir, name);
    try {
      const st = await fsp.stat(fullPath);
      if (!st.isFile()) continue;
      photos.push({
        name,
        size: st.size,
        mtime: st.mtime ? new Date(st.mtime).toISOString() : null,
      });
    } catch {
      // skip unreadable entries
    }
  }
  photos.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
  return photos;
}

async function resolveInspectTaskAlbumPhotoPath(albumDir, fileName) {
  if (!albumDir || !isInspectAlbumPngName(fileName)) return null;
  const resolved = path.resolve(albumDir, path.basename(String(fileName)));
  const albumRoot = path.resolve(albumDir);
  if (resolved !== albumRoot && !resolved.startsWith(albumRoot + path.sep)) return null;
  if (!(await pathExists(resolved))) return null;
  try {
    const st = await fsp.stat(resolved);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  return resolved;
}

async function findTaskDir(taskId, sceneNameHint) {
  const taskIdStr = String(taskId || '');
  if (taskIdStr.startsWith('TASK_INSPECT_')) {
    return findInspectTaskDir(taskIdStr, sceneNameHint);
  }

  if (taskIdStr.startsWith('TASK_MAPPING_')) {
    const taskRecord = taskOrchestrator.getMappingTask(taskIdStr) || null;
    const mapScene = sanitizeSceneKey(taskRecord?.mapName || '');
    const previewRoot = scenePreviewDir(mapScene);
    if (await pathExists(previewRoot)) return previewRoot;
    const sceneRoot = sceneDir(mapScene);
    if (await pathExists(sceneRoot)) return sceneRoot;
  }

  return null;
}

async function resolveMappingChunkFilePath(taskDir, _taskId, fileName) {
  const base = path.basename(String(fileName || ''));
  if (!/^\d+\.pcd$/i.test(base)) return null;
  const candidate = path.join(taskDir, 'mapping-pointcloud', base);
  const root = path.resolve(taskDir, 'mapping-pointcloud');
  const resolved = path.resolve(candidate);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  if (await pathExists(candidate)) return candidate;
  return null;
}

function mappingChunkFileName(chunkIndex) {
  const indexNum = Number(chunkIndex);
  if (!Number.isFinite(indexNum) || indexNum < 0) return null;
  return `${Math.trunc(indexNum)}.pcd`;
}
let uavAlertManager = null;

const COMMAND_ACK_TIMEOUT_MS = parsePositiveInt(process.env.COMMAND_ACK_TIMEOUT_MS, 20000);
const TASK_ACTIVE_TIMEOUT_MS = parsePositiveInt(process.env.TASK_ACTIVE_TIMEOUT_MS, 10000);
const TASK_STOP_TIMEOUT_MS = parsePositiveInt(process.env.TASK_STOP_TIMEOUT_MS, 10000);

function videoCacheKey(serialNumber, camera) {
  return `${serialNumber}::${normalizeVideoCamera(camera)}`;
}

function deleteVideoCacheForUav(serialNumber) {
  if (!serialNumber) return;
  videoStreamCache.delete(serialNumber);
  for (const camera of VIDEO_CAMERAS) {
    videoStreamCache.delete(videoCacheKey(serialNumber, camera));
  }
}

function defaultRtspUrlForUav(ip, camera = 'visible') {
  const port = UAV_RTSP_PORT_BY_CAMERA[normalizeVideoCamera(camera)];
  return `rtsp://${ip}:${port}/video`;
}

function buildVideoStreamResponse({
  key,
  ip,
  port,
  taskId,
  camera = 'visible',
  rtspUrl,
  playUrl,
  streamStatus,
  timestamp,
  streamError = null,
}) {
  return {
    type: 'video_stream_response',
    data: {
      serialNumber: key,
      ip: String(ip),
      port: String(port),
      taskId: taskId || null,
      camera: normalizeVideoCamera(camera),
      success: true,
      streamStatus,
      video_stream_type: 'WHEP',
      rtspUrl,
      URL: playUrl,
      timestamp,
      streamError: streamError || null,
    },
  };
}

function persistVideoStreamResponse(record, { task, taskId, urlIssuedAt }) {
  const data = record.data;
  const camera = normalizeVideoCamera(data.camera);
  videoStreamCache.set(videoCacheKey(data.serialNumber, camera), record);
  if (taskId) {
    try {
      recordTaskVideoStreamState(taskVideoUavKey(data.serialNumber || ''), {
        taskId,
        camera,
        URL: data.URL,
        rtspUrl: data.rtspUrl,
        video_stream_type: data.video_stream_type,
        streamStatus: data.streamStatus,
        urlIssuedAt,
        streamReadyAt: data.streamStatus === 'ready' ? data.timestamp : undefined,
        streamError: data.streamError,
        updatedAt: data.timestamp,
      });
    } catch {
      // ignore
    }
  }
  if (task) {
    const field = camera === 'infrared' ? 'infraredVideoStream' : 'videoStream';
    const prev = task[field] && typeof task[field] === 'object' ? task[field] : {};
    task[field] = {
      streamStatus: data.streamStatus,
      urlIssuedAt: prev.urlIssuedAt || urlIssuedAt || data.timestamp,
      readyAt: data.streamStatus === 'ready' ? data.timestamp : prev.readyAt || null,
      url: data.URL,
      rtspUrl: data.rtspUrl,
      error: data.streamError || null,
    };
  }
}

function activateUavCameraStream({ ip, port, taskId, sceneKey, task, broadcastClients = true, camera, uavKey }) {
  const normalizedCamera = normalizeVideoCamera(camera);
  const rtspUrl = defaultRtspUrlForUav(String(ip), normalizedCamera);
  const now = new Date().toISOString();
  const playUrl = playUrlForUav(uavKey, normalizedCamera);
  const shouldRecord =
    Boolean(sceneKey && taskId && typeof rtspUrl === 'string') && process.env.SKIP_TASK_VIDEO_RECORDING !== '1';

  const connectingRecord = buildVideoStreamResponse({
    key: uavKey,
    ip,
    port,
    taskId,
    camera: normalizedCamera,
    rtspUrl,
    playUrl,
    streamStatus: 'connecting',
    timestamp: now,
  });
  persistVideoStreamResponse(connectingRecord, { task, taskId, urlIssuedAt: now });
  if (broadcastClients) {
    broadcastToClients(connectingRecord);
  }

  void (async () => {
    let streamStatus = 'connecting';
    let streamError = null;
    try {
      await ensureStreamForUav({ serialNumber: uavKey, rtspUrl, camera: normalizedCamera });
      const waited = await waitUntilUavStreamReady({
        serialNumber: uavKey,
        camera: normalizedCamera,
        isCancelled: task ? () => isTerminalTaskStatus(task.status) : undefined,
      });
      if (waited.reason === 'disabled' || waited.reason === 'cancelled') {
        streamStatus = 'connecting';
      } else if (waited.ok) {
        streamStatus = 'ready';
      } else {
        streamStatus = 'failed';
        streamError = waited.reason || 'stream_not_ready';
      }
    } catch (e) {
      streamStatus = 'failed';
      streamError = e && e.message ? e.message : 'ensure_video_stream_failed';
      logger.error(
        baseLogFields({
          uavKey,
          route: 'VIDEO_STREAM_ENSURE',
          error: streamError,
          camera: normalizedCamera,
        }),
        'Failed to ensure video stream for UAV',
      );
    }

    if (streamStatus !== 'connecting') {
      const settledAt = new Date().toISOString();
      const settled = buildVideoStreamResponse({
        key: uavKey,
        ip,
        port,
        taskId,
        camera: normalizedCamera,
        rtspUrl,
        playUrl,
        streamStatus,
        timestamp: settledAt,
        streamError,
      });
      persistVideoStreamResponse(settled, { task, taskId, urlIssuedAt: now });
      if (broadcastClients) {
        broadcastToClients(settled);
      }
    }

    if (!shouldRecord || (task && isTerminalTaskStatus(task.status))) return;
    try {
      const recording = await ensureRecordingForTask({
        serialNumber: uavKey,
        taskId,
        rtspUrl,
        sceneKey,
        camera: normalizedCamera,
      });
      if (!recording) return;
      recordTaskVideoRecordingState(taskVideoUavKey(uavKey), {
        taskId,
        camera: normalizedCamera,
        recordingStatus: 'recording',
        recordingFile: recording.filePath || null,
        recordingStartedAt: recording.startedAt || null,
        recordingStoppedAt: null,
        recordingStopReason: null,
        updatedAt: now,
      });
    } catch (e) {
      logger.error(
        baseLogFields({
          uavKey,
          taskId,
          route: 'VIDEO_RECORD_ENSURE',
          error: e && e.message ? e.message : 'ensure_recording_failed',
          camera: normalizedCamera,
        }),
        'Failed to start MediaMTX recording',
      );
    }
  })();

  logger.info(
    baseLogFields({
      uavKey,
      route: 'VIDEO_STREAM_ACTIVATE',
      status: 200,
      taskId: taskId || undefined,
      streamStatus: 'connecting',
      camera: normalizedCamera,
    }),
    `Activated UAV video stream: camera=${normalizedCamera}, rtspUrl=${rtspUrl}, playUrl=${playUrl}`,
  );

  return { rtspUrl, wsUrl: playUrl, camera: normalizedCamera };
}

function activateUavVideoStream({ ip, port, taskId, sceneKey, task, broadcastClients = true }) {
  const { key } = resolveConnectedUav({ ip, port });
  if (!key) {
    logger.warn(
      baseLogFields({
        uavKey: null,
        route: 'VIDEO_STREAM_ENSURE',
        error: 'uav_not_found',
      }),
      'Cannot activate video stream: UAV not resolved by SN',
    );
    return null;
  }
  const visible = activateUavCameraStream({
    ip,
    port,
    taskId,
    sceneKey,
    task,
    broadcastClients,
    camera: 'visible',
    uavKey: key,
  });
  activateUavCameraStream({
    ip,
    port,
    taskId,
    sceneKey,
    task,
    broadcastClients,
    camera: 'infrared',
    uavKey: key,
  });
  return visible;
}

async function finalizeMappingPreviewMeta(task) {
  if (!task || !task.mapName) return;
  const sceneKey = sanitizeSceneKey(task.mapName);
  try {
    await updatePreviewMetaFromMapping(sceneKey, { mappingTaskId: task.taskId });
    logger.info(
      baseLogFields({
        uavKey: task.key,
        taskId: task.taskId,
        route: 'MAPPING_PREVIEW_META',
        status: 200,
        sceneKey,
      }),
      'Updated preview scene meta after mapping',
    );
  } catch (e) {
    logger.warn(
      baseLogFields({
        uavKey: task.key,
        taskId: task.taskId,
        route: 'MAPPING_PREVIEW_META',
        error: e && e.message ? e.message : 'meta_update_failed',
      }),
      'Failed to update preview scene meta after mapping',
    );
  }
}

let taskOrchestrator;
let pointcloudPipeline;
const commandAckTracker = createCommandAckTracker({
  timeoutMs: COMMAND_ACK_TIMEOUT_MS,
  onTimeout: (entry) => taskOrchestrator.onCommandAckTimeout(entry),
});

function scheduleCommandAck(entry) {
  commandAckTracker.schedule(entry);
}

function recordCommandAck({ key, taskId, cmdType, ok, reason, receivedAt }) {
  try {
    const ev = recordFlightLogEvent({
      uavKey: key,
      type: FLIGHT_LOG_EVENT_TYPES.cmd_ack,
      ts: typeof receivedAt === 'string' ? receivedAt : new Date().toISOString(),
      taskId,
      payload: { cmdType, ok: !!ok, reason: reason || null, receivedAt: receivedAt || null },
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }
}

taskOrchestrator = createTaskOrchestrator({
  broadcastToClients: (payload) => broadcastToClients(payload),
  recordFlightLogEvent,
  flightLogEventTypes: FLIGHT_LOG_EVENT_TYPES,
  recordInspectTask,
  getLatestRunningInspectTaskId,
  activateUavVideoStream: (options) => activateUavVideoStream(options),
  stopTaskRecordingAndPersist: (...args) => stopTaskRecordingAndPersist(...args),
  finalizeMappingPreviewMeta,
  onMappingPointcloudFinalize: async (task) => {
    if (!pointcloudPipeline || !task || !task.mapName || !task.taskId) return;
    await pointcloudPipeline.onMappingTaskFinished({
      taskId: task.taskId,
      sceneKey: sanitizeSceneKey(task.mapName),
    });
  },
  onInspectPointcloudFinalize: async (task) => {
    if (!pointcloudPipeline || !task || !task.taskId) return;
    const sceneMeta = inspectTaskSceneStore.get(inspectTaskStoreKey(task.key, task.taskId));
    const sceneKey = (sceneMeta && sceneMeta.sceneKey) || sanitizeSceneKey(task.sceneName);
    if (!sceneKey) return;
    await pointcloudPipeline.onInspectTaskFinished({
      uavKey: task.key,
      taskId: task.taskId,
      sceneKey,
    });
  },
  deleteVideoStream: (key) => deleteVideoCacheForUav(key),
  scheduleCommandAck: (entry) => commandAckTracker.schedule(entry),
  clearCommandAck: (key, cmdType, taskId) => commandAckTracker.clear(key, cmdType, taskId),
  commandAckTimeoutMs: COMMAND_ACK_TIMEOUT_MS,
  activeTimeoutMs: TASK_ACTIVE_TIMEOUT_MS,
  stopTimeoutMs: TASK_STOP_TIMEOUT_MS,
});

pointcloudPipeline = createPointcloudPipeline({
  logger,
  baseLogFields,
  normalizeSerialNumber,
  getUavKey,
  resolveTaskId: (key, explicitTaskId) => taskOrchestrator.resolveTaskId(key, explicitTaskId),
  getMappingTask: (taskId) => taskOrchestrator.getMappingTask(taskId),
  updatePointcloudStats: (taskId, timestamp) =>
    taskOrchestrator.updatePointcloudStats(taskId, timestamp),
  getInspectTaskSceneMeta: (uavKey, taskId) =>
    inspectTaskSceneStore.get(inspectTaskStoreKey(uavKey, taskId)) || null,
  deleteInspectTaskSceneMeta: ({ uavKey, sceneKey, taskId } = {}) => {
    for (const [key, meta] of inspectTaskSceneStore.entries()) {
      if (uavKey && !String(key).startsWith(`${uavKey}::`)) continue;
      if (sceneKey && String(meta?.sceneKey) !== String(sceneKey)) continue;
      if (taskId && String(meta?.taskId) !== String(taskId)) continue;
      inspectTaskSceneStore.delete(key);
    }
  },
  getClients: () => clients,
  resolveClientUavKey: ({ serialNumber, ip, port } = {}) =>
    normalizeSerialNumber(serialNumber) || (ip && port ? resolveConnectedUav({ ip, port }).key : ''),
});

const uavConnectionManager = createUavConnectionManager({
  runtimeDir,
  logger,
  baseLogFields,
  WebSocket,
  secureModeDefault: UAV_SECURE_MODE,
  tlsConfig: uavTlsConfig,
  broadcastToClients: (payload) => broadcastToClients(payload),
  onMessage: (meta, msg) => handleUavExtraMessage(meta, msg),
  onBinaryFrame: (meta, buffer) => pointcloudPipeline.processBinaryFrame(meta, buffer),
  getUavBusyInfo: (key) => taskOrchestrator.getUavBusyInfo(key),
  onRemove: (context) => cleanupRemovedUavBusinessData(context),
  onPurge: (context) => purgeRemovedUavBusinessData(context),
});

/**
 * Dangerous command gate: require connected socket; when secureMode=tls also require success (mTLS+SN).
 * @returns {{ ok: true, key: string, state: object } | { ok: false, status: number, error: string }}
 */
function assertUavCommandReady({ ip, port, serialNumber } = {}) {
  const { key, state } = resolveConnectedUav({ ip, port, serialNumber });
  if (!state || !state.socket || state.socket.readyState !== WebSocket.OPEN) {
    return { ok: false, status: 503, error: 'uav_offline' };
  }
  const secureMode = normalizeSecureMode(state.meta?.secureMode, UAV_SECURE_MODE);
  if (secureMode === 'tls' && (state.status !== 'success' || !state.snVerified)) {
    return { ok: false, status: 403, error: 'uav_not_secure' };
  }
  return { ok: true, key, state };
}

async function stopTaskRecordingAndPersist(ip, port, taskId, reason, atIso, terminalStatus = null) {
  if (!ip || !port || !taskId) return;
  const serialNumber = resolveConnectedUav({ ip, port }).key;
  if (!serialNumber) return;
  const stoppedByCamera = await Promise.all(
    VIDEO_CAMERAS.map((camera) => stopRecordingForTask({ serialNumber, taskId, reason, camera })),
  );
  const stopped = stoppedByCamera.find((item) => item && item.stopped) || null;
  if (!stopped) return;
  const sceneMeta = inspectTaskSceneStore.get(inspectTaskStoreKey(resolveConnectedUav({ ip, port }).key || '', taskId)) || null;
  try {
    stoppedByCamera.forEach((item, index) => {
      if (!item || !item.stopped) return;
      recordTaskVideoRecordingState(taskVideoUavKey(serialNumber), {
        taskId,
        camera: VIDEO_CAMERAS[index],
        recordingStatus: 'stopped',
        recordingFile: item.filePath || null,
        recordingStartedAt: item.startedAt || null,
        recordingStoppedAt: item.stoppedAt || atIso || new Date().toISOString(),
        recordingStopReason: item.reason || reason || null,
        updatedAt: atIso || new Date().toISOString(),
      });
    });
  } catch {
    // ignore
  }
  if (sceneMeta && String(taskId).startsWith('TASK_INSPECT_')) {
    const taskDir = sceneInspectTaskDir(sceneMeta.sceneKey, taskId);
    const videoFields = await videoDetailFieldsForDir(taskDir);
    void writeInspectTaskDetailFile(
      { ...sceneMeta, taskId },
      {
        scene_name: sceneMeta.sceneName,
        route_name: sceneMeta.routeName,
        exec_time: sceneMeta.execTime,
        taskId,
        status: terminalStatus || 'cancelled',
        ...videoFields,
        recordingStoppedAt: stopped.stoppedAt || atIso || new Date().toISOString(),
      },
    ).catch(() => {});
  }
}

const bleProvisionManager = new BleProvisionManager({
  runtimeDir,
  onProvisioned: async (result) =>
    uavConnectionManager.registerUav({
      id: result.uavId,
      serialNumber: result.serialNumber,
      ip: result.ip,
      port: result.wsPort,
    }),
});

bleProvisionManager.on('event', (event) => {
  broadcastToClients({ type: 'ble_provision_event', data: event });
});

mountBleRoutes(app, { bleProvisionManager });

// 查询单个 UAV 详情（用于前端刷新时拉取最新 ID 和连接状态）
app.get('/uav/detail', async (req, res) => {
  const { ip, port } = req.query || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip and port are required' });
  }

  const list = await uavConnectionManager.loadUavStore();
  const item = list.find((u) => u.ip === ip && u.port === port);
  if (!item) {
    return res.status(404).json({ ok: false, error: 'uav not found' });
  }

  const { state } = uavConnectionManager.resolveConnectedUav({ ip, port });
  const status = state && (state.status === 'success' || state.status === 'failed' || state.status === 'connecting')
    ? state.status
    : 'failed';

  return res.json({ ok: true, data: { ...item, status } });
});

mountLocalStorageRoutes(app);

app.post('/uav/rename', async (req, res) => {
  const { ip, port, id } = req.body || {};
  if (!ip || !port || !id) {
    return res.status(400).json({ ok: false, error: 'ip, port, id are required' });
  }

  const renamed = await uavConnectionManager.renameUav({ ip, port, id });
  if (!renamed) {
    return res.status(404).json({ ok: false, error: 'uav not found' });
  }

  return res.json({ ok: true });
});

// 更新低电量行为，并通过 WebSocket 转发给对应 UAV
app.post('/uav/low-battery-mode', (req, res) => {
  const { ip, port, mode } = req.body || {};
  if (!ip || !port || !mode || (mode !== 'return' && mode !== 'land')) {
    return res
      .status(400)
      .json({ ok: false, error: 'ip, port, mode(return|land) are required' });
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;

  const message = {
    type: 'low_battery_mode',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      mode,
      timestamp: new Date().toISOString(),
    }),
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, route: 'POST /uav/low-battery-mode', error: e && e.message ? e.message : 'send_low_battery_mode_failed' }), 'Failed to send low_battery_mode to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  return res.json({ ok: true });
});

// 查询巡检任务历史（服务端存储）
app.get('/uav/inspect-tasks', (req, res) => {
  const { ip, port, limit } = req.query || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip and port are required' });
  }
  const key = inspectTaskUavKey(resolveConnectedUav({ ip, port }).key || '');
  const list = listInspectTasks(key, Number(limit));
  return res.json({ ok: true, data: { tasks: list } });
});

// 查询飞行日志（事件时间线）
app.get('/uav/flight-log', (req, res) => {
  const { ip, port, limit, taskId, types, since, serialNumber } = req.query || {};
  const uavKey =
    normalizeSerialNumber(serialNumber) ||
    resolveConnectedUav({ ip, port, serialNumber }).key ||
    null;
  if (!uavKey) {
    if (!ip || !port) {
      return res.status(400).json({ ok: false, error: 'ip and port (or serialNumber) are required' });
    }
    return res.status(404).json({ ok: false, error: 'uav not found' });
  }
  const typeArr = typeof types === 'string' && types.trim()
    ? types
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  const sinceTs = typeof since === 'string' && since.trim() ? since.trim() : null;

  const events = queryFlightLogEvents({
    uavKey,
    limit: Number(limit),
    types: typeArr || undefined,
    taskId: typeof taskId === 'string' && taskId.trim() ? taskId.trim() : undefined,
    sinceTs: sinceTs || undefined,
  });

  return res.json({ ok: true, data: { events } });
});

// 更新灯光亮度挡位，并通过 WebSocket 转发给对应 UAV
app.post('/uav/light-intensity', (req, res) => {
  const { ip, port, level } = req.body || {};
  if (
    !ip ||
    !port ||
    typeof level !== 'number' ||
    !Number.isInteger(level) ||
    level < 0 ||
    level > 5
  ) {
    return res.status(400).json({
      ok: false,
      error: 'ip, port, level(0-5) are required',
    });
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;

  const message = {
    type: 'light_intensity',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      level,
      timestamp: new Date().toISOString(),
    }),
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, route: 'POST /uav/light-intensity', error: e && e.message ? e.message : 'send_light_intensity_failed' }), 'Failed to send light_intensity to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  return res.json({ ok: true });
});

// 下发 RTK 服务配置。凭据只进入发往 UAV 的报文，不写入飞行日志。
app.post('/uav/rtk-config', (req, res) => {
  const parsed = parseRtkConfigBody(req.body || {});
  if (!parsed.ok) {
    return res.status(400).json({ ok: false, error: parsed.error });
  }
  const { ip, port, host, servicePort, mountpoint, username, password, tls } = parsed.value;

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;
  const robot = state.lastRobotState;
  const gate = assertRtkConfigPreconditions({
    hasState: Boolean(robot),
    flightMode: robot && robot.flight_mode,
    missionState: robot && robot.mission_state,
    busy: taskOrchestrator.getUavBusyInfo(key).busy,
  });
  if (!gate.ok) {
    return res.status(gate.status).json({ ok: false, error: gate.error });
  }

  const now = new Date().toISOString();
  const taskId = newRtkConfigTaskId();
  const message = {
    type: 'rtk_config',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      host,
      port: servicePort,
      mountpoint,
      username,
      password,
      tls,
      timestamp: now,
    }),
    taskId,
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: key,
        taskId,
        route: 'POST /uav/rtk-config',
        error: e && e.message ? e.message : 'send_rtk_config_failed',
      }),
      'Failed to send rtk_config to UAV',
    );
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  scheduleCommandAck({ key, taskId, cmdType: 'rtk_config', taskKind: 'rtk' });
  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'rtk_config',
      params: rtkConfigLogParams(parsed.value),
      ts: now,
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }

  return res.json({ ok: true, data: { taskId } });
});

// 返航：向指定 UAV 下发 cmd_return 指令
app.post('/uav/return', (req, res) => {
  const { ip, port } = req.body || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip, port are required' });
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;

  const now = new Date().toISOString();
  const taskId = `TASK_RETURN_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;

  const message = {
    type: 'cmd_return',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      timestamp: now,
    }),
    taskId,
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, taskId, route: 'POST /uav/return', error: e && e.message ? e.message : 'send_cmd_return_failed' }), 'Failed to send cmd_return to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'cmd_return',
      params: { timestamp: now },
      ts: now,
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }

  taskOrchestrator.beginFlightCommand(key, 'cmd_return', taskId, now);

  return res.json({ ok: true, data: { taskId } });
});

// 降落：向指定 UAV 下发 cmd_land 指令
app.post('/uav/land', (req, res) => {
  const { ip, port } = req.body || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip, port are required' });
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;

  const now = new Date().toISOString();
  const taskId = `TASK_LAND_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;

  const message = {
    type: 'cmd_land',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      timestamp: now,
    }),
    taskId,
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, taskId, route: 'POST /uav/land', error: e && e.message ? e.message : 'send_cmd_land_failed' }), 'Failed to send cmd_land to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId,
      cmdType: 'cmd_land',
      params: { timestamp: now },
      ts: now,
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }

  taskOrchestrator.beginFlightCommand(key, 'cmd_land', taskId, now);

  return res.json({ ok: true, data: { taskId } });
});

/**
 * 向 UAV WebSocket 转发 cmd_inspect（由 POST /uav/inspect 调用）。
 * @returns {{ ok: true, inspectTaskId: string } | { ok: false, error: string }}
 */
function forwardCmdInspectToUav(payload) {
  const { ip, port, scene_name, route_name, exec_time, taskId } = payload || {};
  if (!ip || !port || !scene_name || !route_name || !exec_time || !taskId) {
    return { ok: false, error: 'missing_fields' };
  }
  if (typeof taskId !== 'string' || !taskId.startsWith('TASK_INSPECT_')) {
    return { ok: false, error: 'invalid_taskId' };
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return { ok: false, error: ready.error };
  }
  const { key, state } = ready;

  const now = new Date().toISOString();
  const inspectTaskId = String(taskId);
  const normalizedSceneName = normalizeInspectSceneName(scene_name);
  const message = {
    type: 'cmd_inspect',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      scene_name: normalizedSceneName,
      route_name: String(route_name),
      exec_time: String(exec_time),
      timestamp: now,
    }),
    taskId: inspectTaskId,
  };

  try {
    state.socket.send(JSON.stringify(message));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, taskId, route: 'POST /uav/inspect', error: e && e.message ? e.message : 'send_cmd_inspect_failed' }), 'Failed to send cmd_inspect to UAV');
    return { ok: false, error: 'send_failed' };
  }

  deleteVideoCacheForUav(key);

  return { ok: true, inspectTaskId };
}

// 巡检：向指定 UAV 下发 cmd_inspect（走 HTTP）；TASK_INSPECT_* 由 Server 生成（对齐建图）
app.post('/uav/inspect', async (req, res) => {
  const b = { ...(req.body || {}) };
  if (b.scene_name) {
    b.scene_name = normalizeInspectSceneName(b.scene_name);
  }
  let gpsRoute = false;
  if (b.scene_name) {
    const sceneKey = sanitizeSceneKey(String(b.scene_name));
    gpsRoute = await routeFileIsGps(sceneKey, b.route_name);
    if (!gpsRoute && !(await hasMissionSceneData(sceneKey))) {
      return res.status(403).json({ ok: false, error: 'mission_scene_unavailable' });
    }
  }

  const resolvedInspectUav = resolveConnectedUav({ ip: b.ip, port: b.port });
  if (resolvedInspectUav.key) {
    const busy = taskOrchestrator.getUavBusyInfo(resolvedInspectUav.key);
    if (busy.busy) {
      return res.status(409).json({ ok: false, error: 'uav_busy', data: busy });
    }
  }

  const inspectTaskId = `TASK_INSPECT_${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
  b.taskId = inspectTaskId;

  // 服务端任务历史记录（审计/多端同步）
  try {
    if (b.ip && b.port) {
      const sceneKey = sanitizeSceneKey(String(b.scene_name || 'default_scene'));
      const taskMeta = {
        sceneKey,
        sceneName: String(b.scene_name || ''),
        routeName: String(b.route_name || ''),
        execTime: String(b.exec_time || ''),
        taskId: inspectTaskId,
        createdAt: new Date().toISOString(),
      };
      const inspectMergeKey = inspectTaskStoreKey(resolveConnectedUav({ ip: b.ip, port: b.port }).key || getUavKey({ serialNumber: b.serialNumber }), inspectTaskId);
      inspectTaskSceneStore.set(inspectMergeKey, taskMeta);
      void pointcloudPipeline.onInspectTaskStarted({
        uavKey: resolveConnectedUav({ ip: b.ip, port: b.port }).key || getUavKey({ serialNumber: b.serialNumber }),
        taskId: inspectTaskId,
        sceneKey,
      });
      const detail = {
        taskId: taskMeta.taskId,
        scene_name: taskMeta.sceneName,
        route_name: taskMeta.routeName,
        exec_time: taskMeta.execTime,
        status: 'sent',
        createdAt: taskMeta.createdAt,
        ...visibleVideoDetailFields(),
        albumDir: '相册',
      };
      if (!gpsRoute) detail.pointcloud = '点云.pcd';
      void writeInspectTaskDetailFile(taskMeta, detail).catch(() => {});
      void ensureDir(path.join(sceneInspectTaskDir(sceneKey, inspectTaskId), '相册')).catch(() => {});
      recordInspectTask(inspectTaskUavKey(resolveConnectedUav({ ip: b.ip, port: b.port }).key || ''), {
        inspectTaskId,
        scene_name: b.scene_name,
        route_name: b.route_name,
        exec_time: b.exec_time,
        status: 'sent',
        createdAt: new Date().toISOString(),
      });
    }
  } catch (e) {
    logger.error(baseLogFields({ route: 'POST /uav/inspect', error: e && e.message ? e.message : 'record_inspect_task_failed' }), 'Failed to record inspect task history');
  }
  const result = forwardCmdInspectToUav(b);
  if (!result.ok) {
    const status =
      result.error === 'missing_fields' || result.error === 'invalid_taskId'
        ? 400
        : result.error === 'uav_offline'
          ? 503
          : result.error === 'uav_not_secure'
            ? 403
            : result.error === 'uav not connected'
              ? 409
              : 500;
    return res.status(status).json({ ok: false, error: result.error });
  }

  const inspectNow = new Date().toISOString();
  const inspectKey = inspectTaskUavKey(resolveConnectedUav({ ip: b.ip, port: b.port }).key || '');
  taskOrchestrator.createInspectTask({
    taskId: result.inspectTaskId,
    key: inspectKey,
    ip: String(b.ip),
    port: String(b.port),
    sceneName: b.scene_name,
    routeName: b.route_name,
    execTime: b.exec_time,
    createdAt: inspectNow,
    sceneKey: sanitizeSceneKey(String(b.scene_name || '')),
  });

  try {
    const evInspect = recordCmdSentFlightLog({
      ip: b.ip,
      port: b.port,
      taskId: result.inspectTaskId,
      cmdType: 'cmd_inspect',
      params: { scene_name: b.scene_name, route_name: b.route_name, exec_time: b.exec_time },
    });
    if (evInspect) broadcastToClients({ type: 'flight_log_event', data: evInspect });
  } catch {
    // ignore
  }
  return res.json({ ok: true, data: { taskId: result.inspectTaskId, status: 'sent', ackRequired: true } });
});

/**
 * 向指定 UAV 补发航线（route_file）。按资源库中的航线文件名查找并下发，需 command_ack。
 * Body: { ip, port, route_name, scene_name? }
 */
app.post('/uav/route-file', async (req, res) => {
  const b = req.body || {};
  const ip = typeof b.ip === 'string' ? b.ip.trim() : '';
  const port = b.port == null ? '' : String(b.port).trim();
  const routeName = typeof b.route_name === 'string' ? b.route_name.trim() : '';
  const sceneName = typeof b.scene_name === 'string' ? b.scene_name.trim() : '';
  if (!ip || !port || !routeName) {
    return res.status(400).json({ ok: false, error: 'missing_fields' });
  }

  const sceneKey = sceneName ? sanitizeSceneKey(normalizeInspectSceneName(sceneName) || sceneName) : null;
  const asset = await findRouteAssetByName({ routeName, sceneKey });
  if (!asset) {
    return res.status(404).json({ ok: false, error: 'route_not_found' });
  }
  const loaded = await loadRouteJsonForAsset(asset);
  if (!loaded.ok) {
    const status = loaded.error === 'not_found' ? 404 : 400;
    return res.status(status).json({ ok: false, error: loaded.error || 'invalid_route' });
  }

  const result = sendRouteFileToUav({
    ip,
    port,
    name: loaded.name || routeName,
    routeJson: loaded.routeJson,
  });
  if (!result.ok) {
    const status =
      result.error === 'missing_fields'
        ? 400
        : result.error === 'uav_offline'
          ? 503
          : result.error === 'uav_not_secure'
            ? 403
            : result.error === 'uav not connected'
              ? 409
              : 500;
    return res.status(status).json({ ok: false, error: result.error });
  }

  return res.json({
    ok: true,
    data: {
      taskId: result.taskId,
      status: 'sent',
      ackRequired: true,
      route_name: loaded.name || routeName,
      assetId: loaded.id || asset.id || null,
    },
  });
});

/**
 * 向指定 UAV 补发 GPS 航线（gps_route_file）。
 * Body: { ip, port, route_name, scene_name? }
 */
app.post('/uav/gps-route-file', async (req, res) => {
  const b = req.body || {};
  const ip = typeof b.ip === 'string' ? b.ip.trim() : '';
  const port = b.port == null ? '' : String(b.port).trim();
  const routeName = typeof b.route_name === 'string' ? b.route_name.trim() : '';
  const sceneName = typeof b.scene_name === 'string' ? b.scene_name.trim() : '';
  if (!ip || !port || !routeName) {
    return res.status(400).json({ ok: false, error: 'missing_fields' });
  }
  const sceneKey = sceneName ? sanitizeSceneKey(normalizeInspectSceneName(sceneName) || sceneName) : null;
  const asset = await findRouteAssetByName({ routeName, sceneKey });
  if (!asset) return res.status(404).json({ ok: false, error: 'route_not_found' });
  const loaded = await loadRouteJsonForAsset(asset);
  if (!loaded.ok) {
    const status = loaded.error === 'not_found' ? 404 : 400;
    return res.status(status).json({ ok: false, error: loaded.error || 'invalid_route' });
  }
  if (loaded.routeJson.routeType !== 'gps') {
    return res.status(400).json({ ok: false, error: 'invalid_gps_route' });
  }
  const result = sendGpsRouteFileToUav({
    ip,
    port,
    name: loaded.name || routeName,
    routeJson: loaded.routeJson,
  });
  if (!result.ok) {
    const status =
      result.error === 'missing_fields'
        ? 400
        : result.error === 'uav_offline'
          ? 503
          : result.error === 'uav_not_secure'
            ? 403
            : result.error === 'uav not connected'
              ? 409
              : 500;
    return res.status(status).json({ ok: false, error: result.error });
  }
  return res.json({
    ok: true,
    data: {
      taskId: result.taskId,
      status: 'sent',
      ackRequired: true,
      route_name: loaded.name || routeName,
      assetId: loaded.id || asset.id || null,
    },
  });
});

/**
 * 向指定 UAV 补发轨迹系数（trajectory_file）。轨迹必须与资源库航线同 stem。
 * Body: { ip, port, route_name, scene_name? }
 */
app.post('/uav/trajectory-file', async (req, res) => {
  const b = req.body || {};
  const ip = typeof b.ip === 'string' ? b.ip.trim() : '';
  const port = b.port == null ? '' : String(b.port).trim();
  const routeName = typeof b.route_name === 'string' ? b.route_name.trim() : '';
  const sceneName = typeof b.scene_name === 'string' ? b.scene_name.trim() : '';
  if (!ip || !port || !routeName) {
    return res.status(400).json({ ok: false, error: 'missing_fields' });
  }

  const sceneKey = sceneName ? sanitizeSceneKey(normalizeInspectSceneName(sceneName) || sceneName) : null;
  const asset = await findRouteAssetByName({ routeName, sceneKey });
  if (!asset) return res.status(404).json({ ok: false, error: 'route_not_found' });
  const loaded = await loadTrajectoryJsonForAsset(asset);
  if (!loaded.ok) {
    const status = loaded.error === 'trajectory_not_found' ? 404 : 400;
    return res.status(status).json({ ok: false, error: loaded.error });
  }

  const result = sendTrajectoryFileToUav({
    ip,
    port,
    name: loaded.name,
    routeName: loaded.routeName,
    trajectoryJson: loaded.trajectoryJson,
  });
  if (!result.ok) {
    const status =
      result.error === 'missing_fields'
        ? 400
        : result.error === 'uav_offline'
          ? 503
          : result.error === 'uav_not_secure'
            ? 403
            : result.error === 'uav not connected'
              ? 409
              : 500;
    return res.status(status).json({ ok: false, error: result.error });
  }

  return res.json({
    ok: true,
    data: {
      taskId: result.taskId,
      status: 'sent',
      ackRequired: true,
      route_name: loaded.routeName,
      trajectory_name: loaded.name,
      assetId: loaded.id || asset.id || null,
    },
  });
});

// 开始建图：向指定 UAV 下发 cmd_mapping 指令
app.post('/uav/start-mapping', async (req, res) => {
  const { ip, port, mapName, record } = req.body || {};
  if (!ip || !port || !mapName || typeof mapName !== 'string') {
    return res.status(400).json({ ok: false, error: 'ip, port, mapName are required' });
  }
  const recordOnUav = record === true;

  const mapSceneKey = sanitizeSceneKey(mapName);
  try {
    if (await hasMappingSceneData(mapSceneKey)) {
      return res.status(400).json({
        ok: false,
        error: 'map_name_duplicate',
        data: { sceneKey: mapSceneKey, exists: true },
      });
    }
  } catch (e) {
    logger.warn(
      baseLogFields({
        route: 'POST /uav/start-mapping',
        error: e && e.message ? e.message : 'check_map_name_failed',
        sceneKey: mapSceneKey,
      }),
      'Failed to check mapping scene name before start',
    );
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;
  const busy = taskOrchestrator.getUavBusyInfo(key);
  if (busy.busy) {
    return res.status(409).json({ ok: false, error: 'uav_busy', data: busy });
  }

  const now = new Date().toISOString();
  const randomSuffix = Math.random().toString(36).slice(2, 12).toUpperCase();
  const mappingTaskId = `TASK_MAPPING_${randomSuffix}`;

  const cmdMapping = {
    type: 'cmd_mapping',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      map_name: mapSceneKey,
      timestamp: now,
      record: recordOnUav,
    }),
    taskId: mappingTaskId,
  };

  try {
    state.socket.send(JSON.stringify(cmdMapping));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, taskId: mappingTaskId, route: 'POST /uav/start-mapping', error: e && e.message ? e.message : 'send_start_mapping_failed' }), 'Failed to send start-mapping commands to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  try {
    const ev0 = recordCmdSentFlightLog({
      ip,
      port,
      taskId: mappingTaskId,
      cmdType: 'cmd_mapping',
      params: { map_name: mapSceneKey, timestamp: now, record: recordOnUav },
      ts: now,
    });
    if (ev0) broadcastToClients({ type: 'flight_log_event', data: ev0 });
  } catch {
    // ignore
  }

  deleteVideoCacheForUav(key);

  taskOrchestrator.createMappingTask({
    taskId: mappingTaskId,
    key,
    ip: String(ip),
    port: String(port),
    mapName: mapSceneKey,
    createdAt: now,
    sceneKey: mapSceneKey,
  });

  void pointcloudPipeline
    .onMappingTaskStarted({
      taskId: mappingTaskId,
      sceneKey: mapSceneKey,
      createdAt: now,
    })
    .catch((e) => {
      logger.error(
        baseLogFields({
          uavKey: key,
          taskId: mappingTaskId,
          route: 'POST /uav/start-mapping',
          error: e && e.message ? e.message : 'init_mapping_scene_dir_failed',
        }),
        'Failed to initialize mapping scene storage',
      );
    });

  return res.json({
    ok: true,
    data: {
      mappingTaskId,
      status: 'sent',
      ackRequired: true,
    },
  });
});

// 结束建图：向指定 UAV 下发 cmd_end_mapping 指令
app.post('/uav/end-mapping', (req, res) => {
  const { ip, port } = req.body || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip, port are required' });
  }

  const ready = assertUavCommandReady({ ip, port });
  if (!ready.ok) {
    return res.status(ready.status).json({ ok: false, error: ready.error });
  }
  const { key, state } = ready;

  const mappingTaskId = taskOrchestrator.getMappingTaskId(key);
  if (!mappingTaskId) {
    return res.status(409).json({ ok: false, error: 'no_mapping_task' });
  }

  const now = new Date().toISOString();
  const cmdEnd = {
    type: 'cmd_end_mapping',
    data: uavOutboundCommandData(state, {
      ip: String(state.meta?.ip || ip),
      timestamp: now,
    }),
    taskId: mappingTaskId,
  };

  try {
    state.socket.send(JSON.stringify(cmdEnd));
  } catch (e) {
    logger.error(baseLogFields({ uavKey: key, taskId: mappingTaskId, route: 'POST /uav/end-mapping', error: e && e.message ? e.message : 'send_end_mapping_failed' }), 'Failed to send end-mapping command to UAV');
    return res.status(500).json({ ok: false, error: 'send_failed' });
  }

  try {
    const ev = recordCmdSentFlightLog({
      ip,
      port,
      taskId: mappingTaskId,
      cmdType: 'cmd_end_mapping',
      params: { timestamp: now },
      ts: now,
    });
    if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
  } catch {
    // ignore
  }

  const task = taskOrchestrator.beginMappingEnd(key, mappingTaskId, now);

  return res.json({ ok: true, data: { mappingTaskId, status: task.status, ackRequired: true } });
});

// 建图名称查重：按 sanitize 后的 sceneKey 检查 scene 目录是否已存在
app.get('/uav/mapping/check-name', async (req, res) => {
  const mapName = typeof req.query?.mapName === 'string' ? req.query.mapName : '';
  if (!mapName.trim()) {
    return res.status(400).json({ ok: false, error: 'mapName is required' });
  }
  const sceneKey = sanitizeSceneKey(mapName);
  try {
    const exists = await hasMappingSceneData(sceneKey);
    return res.json({ ok: true, data: { sceneKey, exists } });
  } catch (e) {
    logger.error(
      baseLogFields({
        route: 'GET /uav/mapping/check-name',
        error: e && e.message ? e.message : 'check_name_failed',
      }),
      'Failed to check mapping map name',
    );
    return res.status(500).json({ ok: false, error: 'check_failed' });
  }
});

// 查询某个 UAV 是否存在未完成的建图任务以及对应任务信息
app.get('/uav/mapping/history', (req, res) => {
  const { ip, port } = req.query || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip and port are required' });
  }

  const key = resolveConnectedUav({ ip, port }).key;
  if (!key) return res.status(404).json({ ok: false, error: 'uav not found' });
  const taskId = taskOrchestrator.getMappingTaskId(key);
  if (!taskId) {
    return res.json({ ok: true, data: null });
  }

  const task = taskOrchestrator.getMappingTask(taskId) || null;
  return res.json({
    ok: true,
    data: task
      ? taskOrchestrator.serializeMappingTask(task)
      : {
          mappingTaskId: taskId,
          taskId,
          key,
          mapName: null,
          status: 'sent',
          createdAt: null,
          updatedAt: null,
          finishedAt: null,
        },
  });
});

// 查询某个 UAV 最近一次可用的视频流地址（仅缓存于内存，不做历史存储）
app.get('/uav/video-stream/latest', (req, res) => {
  const { ip, port } = req.query || {};
  if (!ip || !port) {
    return res.status(400).json({ ok: false, error: 'ip and port are required' });
  }

  const key = resolveConnectedUav({ ip, port }).key;
  if (!key) {
    return res.json({ ok: true, data: null });
  }
  const cached = VIDEO_CAMERAS.map((camera) => videoStreamCache.get(videoCacheKey(key, camera)));
  const hasPlayable = cached.some((record) => record && record.data && record.data.URL);
  if (!hasPlayable) {
    activateUavVideoStream({ ip: String(ip), port: String(port), broadcastClients: false });
  } else {
    for (const camera of VIDEO_CAMERAS) {
      const record = videoStreamCache.get(videoCacheKey(key, camera));
      if (!record || !record.data || !record.data.URL) continue;
      void ensureStreamForUav({
        serialNumber: key,
        camera,
        rtspUrl: record.data.rtspUrl || defaultRtspUrlForUav(String(ip), camera),
      });
    }
  }
  const cameras = {};
  for (const camera of VIDEO_CAMERAS) {
    const record = videoStreamCache.get(videoCacheKey(key, camera));
    if (!record || !record.data || !record.data.URL) continue;
    cameras[camera] = {
      camera,
      URL: record.data.URL,
      rtspUrl: record.data.rtspUrl || null,
      video_stream_type: record.data.video_stream_type || null,
      streamStatus: record.data.streamStatus || null,
      streamError: record.data.streamError || null,
    };
  }
  const visible = cameras.visible || null;
  if (!visible && !cameras.infrared) {
    return res.json({ ok: true, data: null });
  }

  return res.json({
    ok: true,
    data: {
      ip,
      port,
      camera: 'visible',
      URL: visible ? visible.URL : null,
      video_stream_type: visible ? visible.video_stream_type : null,
      success: true,
      streamStatus: visible ? visible.streamStatus : null,
      streamError: visible ? visible.streamError : null,
      cameras,
    },
  });
});

// 查询某个 UAV 的指定任务视频流记录（巡检/建图通用）
app.get('/uav/task-video', (req, res) => {
  const { ip, port, taskId } = req.query || {};
  if (!ip || !port || !taskId) {
    return res.status(400).json({ ok: false, error: 'ip, port and taskId are required' });
  }
  const key = taskVideoUavKey(resolveConnectedUav({ ip, port }).key || '');
  const rec = getTaskVideo(key, String(taskId));
  if (!rec) return res.json({ ok: true, data: null });
  return res.json({
    ok: true,
    data: {
      taskId: rec.taskId || String(taskId),
      videoTaskId: rec.videoTaskId || null,
      status: rec.status || null,
      streamStatus: rec.streamStatus || rec.status || null,
      URL: rec.URL || null,
      rtspUrl: rec.rtspUrl || null,
      video_stream_type: rec.video_stream_type || null,
      urlIssuedAt: rec.urlIssuedAt || null,
      streamReadyAt: rec.streamReadyAt || null,
      streamError: rec.streamError || null,
      recordingStatus: rec.recordingStatus || null,
      recordingFile: rec.recordingFile || null,
      recordingStartedAt: rec.recordingStartedAt || null,
      recordingStoppedAt: rec.recordingStoppedAt || null,
      recordingStopReason: rec.recordingStopReason || null,
      requestedAt: rec.requestedAt || null,
      updatedAt: rec.updatedAt || null,
      camera: 'visible',
      cameras: rec.cameras || null,
    },
  });
});

// 按任务 ID 读取点云索引
app.get('/uav/mapping/:taskId/index', async (req, res) => {
  const { taskId } = req.params;
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }

  const taskDir = await findTaskDir(taskId);
  if (!taskDir || !(await pathExists(taskDir))) {
    return res.json({ ok: true, data: { taskId, chunks: [] } });
  }

  const indexPath = path.join(taskDir, 'index.json');
  if (!(await pathExists(indexPath))) {
    return res.json({ ok: true, data: { taskId, chunks: [] } });
  }

  try {
    const indexData = JSON.parse(await fsp.readFile(indexPath, 'utf-8'));
    return res.json({ ok: true, data: { taskId, chunks: indexData.chunks || [] } });
  } catch (e) {
    logger.error(baseLogFields({ taskId, route: 'GET /uav/mapping/:taskId/index', error: e && e.message ? e.message : 'read_mapping_index_failed' }), 'Failed to read mapping index');
    return res.status(500).json({ ok: false, error: 'index_read_failed' });
  }
});

// 未完成建图的历史恢复：按当前分块即时合并成一份 PCD，避免数千次按块 HTTP
app.get('/uav/mapping/:taskId/snapshot', async (req, res) => {
  const { taskId } = req.params;
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }
  if (!String(taskId).startsWith('TASK_MAPPING_')) {
    return res.status(400).json({ ok: false, error: 'invalid_mapping_taskId' });
  }

  try {
    const snapshot = await pointcloudPipeline.buildMappingSnapshot(taskId);
    if (!snapshot) {
      return res.status(404).json({ ok: false, error: 'task_not_found' });
    }
    res.setHeader('Access-Control-Expose-Headers', 'X-Mapping-Chunk-Count');
    res.setHeader('X-Mapping-Chunk-Count', String(snapshot.chunkCount || 0));
    if (!snapshot.buffer || snapshot.buffer.length === 0) {
      return res.status(204).end();
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(snapshot.buffer.length));
    return res.end(snapshot.buffer);
  } catch (e) {
    logger.error(
      baseLogFields({
        taskId,
        route: 'GET /uav/mapping/:taskId/snapshot',
        error: e && e.message ? e.message : 'mapping_snapshot_failed',
      }),
      'Failed to build mapping snapshot',
    );
    return res.status(500).json({ ok: false, error: 'snapshot_failed' });
  }
});

// 按任务 ID 和 chunkIndex 读取单个点云块（PCD Binary）；文件名为 {chunkIndex}.pcd，不解析 index.json
app.get('/uav/mapping/:taskId/chunk', async (req, res) => {
  const { taskId } = req.params;
  const { chunkIndex } = req.query || {};
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }

  const fileName = mappingChunkFileName(chunkIndex);
  if (!fileName) {
    return res.status(400).json({ ok: false, error: 'valid chunkIndex is required' });
  }

  const taskDir = await findTaskDir(taskId);
  if (!taskDir || !(await pathExists(taskDir))) {
    return res.status(404).json({ ok: false, error: 'task_not_found' });
  }

  const filePath = await resolveMappingChunkFilePath(taskDir, taskId, fileName);
  if (!filePath) {
    return res.status(404).json({ ok: false, error: 'chunk_file_not_found' });
  }

  res.setHeader('Content-Type', 'application/octet-stream');
  fs.createReadStream(filePath).pipe(res);
});

// 按巡检任务 ID 读取合并后的任务点云（scene/<scene>/inspect-result/<taskId>/点云.pcd）
app.get('/uav/inspect/:taskId/pcd', async (req, res) => {
  const { taskId } = req.params;
  const { scene_name: sceneName } = req.query || {};
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }
  if (!String(taskId).startsWith('TASK_INSPECT_')) {
    return res.status(400).json({ ok: false, error: 'invalid_inspect_taskId' });
  }

  const taskDir = await findInspectTaskDir(
    String(taskId),
    typeof sceneName === 'string' && sceneName.trim() ? sceneName.trim() : undefined,
  );
  if (!taskDir) {
    return res.status(404).json({ ok: false, error: 'task_not_found' });
  }

  const pcdPath = await resolveInspectTaskPcdPath(taskDir);
  if (!pcdPath) {
    return res.status(404).json({ ok: false, error: 'pcd_not_found' });
  }

  try {
    const stat = await fsp.stat(pcdPath);
    if (!stat.isFile()) {
      return res.status(404).json({ ok: false, error: 'pcd_not_found' });
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    fs.createReadStream(pcdPath).pipe(res);
  } catch (e) {
    logger.error(
      baseLogFields({
        taskId,
        route: 'GET /uav/inspect/:taskId/pcd',
        error: e && e.message ? e.message : 'read_inspect_pcd_failed',
      }),
      'Failed to read inspect task pcd',
    );
    return res.status(500).json({ ok: false, error: 'read_inspect_pcd_failed' });
  }
});

// 按巡检任务 ID 读取归档视频（scene/<scene>/inspect-result/<taskId>/视频.mp4）
app.get('/uav/inspect/:taskId/video', async (req, res) => {
  const { taskId } = req.params;
  const { scene_name: sceneName, camera } = req.query || {};
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }
  if (!String(taskId).startsWith('TASK_INSPECT_')) {
    return res.status(400).json({ ok: false, error: 'invalid_inspect_taskId' });
  }

  const taskDir = await findInspectTaskDir(
    String(taskId),
    typeof sceneName === 'string' && sceneName.trim() ? sceneName.trim() : undefined,
  );
  if (!taskDir) {
    return res.status(404).json({ ok: false, error: 'task_not_found' });
  }

  const videoPath = await resolveInspectTaskVideoPath(taskDir, camera);
  if (!videoPath) {
    return res.status(404).json({ ok: false, error: 'video_not_found' });
  }

  try {
    const streamed = await streamMp4FileWithRange(req, res, videoPath);
    if (!streamed.ok) {
      return res.status(streamed.status).json({ ok: false, error: streamed.error });
    }
  } catch (e) {
    logger.error(
      baseLogFields({
        taskId,
        route: 'GET /uav/inspect/:taskId/video',
        error: e && e.message ? e.message : 'read_inspect_video_failed',
      }),
      'Failed to read inspect task video',
    );
    return res.status(500).json({ ok: false, error: 'read_inspect_video_failed' });
  }
});

// 列出巡检任务相册（scene/<scene>/inspect-result/<taskId>/相册/*.png）
app.get('/uav/inspect/:taskId/album', async (req, res) => {
  const { taskId } = req.params;
  const { scene_name: sceneName } = req.query || {};
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }
  if (!String(taskId).startsWith('TASK_INSPECT_')) {
    return res.status(400).json({ ok: false, error: 'invalid_inspect_taskId' });
  }

  const taskDir = await findInspectTaskDir(
    String(taskId),
    typeof sceneName === 'string' && sceneName.trim() ? sceneName.trim() : undefined,
  );
  if (!taskDir) {
    return res.status(404).json({ ok: false, error: 'task_not_found' });
  }

  try {
    const albumDir = await resolveInspectTaskAlbumDir(taskDir);
    const photos = albumDir ? await listInspectTaskAlbumPhotos(albumDir) : [];
    return res.json({
      ok: true,
      data: {
        albumDir: albumDir ? path.basename(albumDir) : '相册',
        photos,
      },
    });
  } catch (e) {
    logger.error(
      baseLogFields({
        taskId,
        route: 'GET /uav/inspect/:taskId/album',
        error: e && e.message ? e.message : 'list_inspect_album_failed',
      }),
      'Failed to list inspect task album',
    );
    return res.status(500).json({ ok: false, error: 'list_inspect_album_failed' });
  }
});

// 读取巡检任务相册中的单张 PNG
app.get('/uav/inspect/:taskId/album/:fileName', async (req, res) => {
  const { taskId, fileName } = req.params;
  const { scene_name: sceneName } = req.query || {};
  if (!taskId) {
    return res.status(400).json({ ok: false, error: 'taskId is required' });
  }
  if (!String(taskId).startsWith('TASK_INSPECT_')) {
    return res.status(400).json({ ok: false, error: 'invalid_inspect_taskId' });
  }
  if (!isInspectAlbumPngName(fileName)) {
    return res.status(400).json({ ok: false, error: 'invalid_photo_name' });
  }

  const taskDir = await findInspectTaskDir(
    String(taskId),
    typeof sceneName === 'string' && sceneName.trim() ? sceneName.trim() : undefined,
  );
  if (!taskDir) {
    return res.status(404).json({ ok: false, error: 'task_not_found' });
  }

  const albumDir = await resolveInspectTaskAlbumDir(taskDir);
  if (!albumDir) {
    return res.status(404).json({ ok: false, error: 'album_not_found' });
  }

  const photoPath = await resolveInspectTaskAlbumPhotoPath(albumDir, fileName);
  if (!photoPath) {
    return res.status(404).json({ ok: false, error: 'photo_not_found' });
  }

  try {
    res.setHeader('Content-Type', 'image/png');
    fs.createReadStream(photoPath).pipe(res);
  } catch (e) {
    logger.error(
      baseLogFields({
        taskId,
        route: 'GET /uav/inspect/:taskId/album/:fileName',
        error: e && e.message ? e.message : 'read_inspect_photo_failed',
      }),
      'Failed to read inspect task photo',
    );
    return res.status(500).json({ ok: false, error: 'read_inspect_photo_failed' });
  }
});

function handleCommandAckFromUav(metaFromUav, msg) {
  const key = getUavKey(metaFromUav);
  const data = msg && msg.data && typeof msg.data === 'object' ? msg.data : {};
  const cmdType = typeof data.cmdType === 'string' ? data.cmdType : '';
  const taskId = typeof data.taskId === 'string' ? data.taskId : '';
  const ok = data.ok === true;
  const reason = typeof data.reason === 'string' ? data.reason : null;
  const receivedAt = typeof data.receivedAt === 'string' ? data.receivedAt : new Date().toISOString();

  broadcastToClients({
    type: 'command_ack',
    data: {
      ...data,
      serialNumber: key || null,
      ip: metaFromUav.ip,
      port: String(metaFromUav.port),
      cmdType,
      taskId: taskId || null,
      ok,
      reason,
      receivedAt,
    },
  });
  recordCommandAck({ key, taskId, cmdType, ok, reason, receivedAt });
  taskOrchestrator.onCommandAck({ key, cmdType, taskId, ok, reason, receivedAt });
}


function getUavKey(meta) {
  return uavConnectionManager.getUavKey(meta);
}

function findUavStateByEndpoint(ip, port) {
  return uavConnectionManager.findUavStateByEndpoint(ip, port);
}

function resolveConnectedUav(query) {
  return uavConnectionManager.resolveConnectedUav(query);
}

function uavOutboundCommandData(stateOrKey, extra = {}) {
  return uavConnectionManager.uavOutboundCommandData(stateOrKey, extra);
}

async function cleanupRemovedUavBusinessData({ key }) {
  taskOrchestrator.clearUav(key);
  if (uavAlertManager) uavAlertManager.deleteUavAlerts(key);
  deleteVideoCacheForUav(key);
  await pointcloudPipeline.onUavRemoved(key);

  try {
    await stopRecordingsForUav({ serialNumber: key, reason: 'uav_removed' });
  } catch {
    // ignore
  }
  try {
    await stopLiveStreamForUav({ serialNumber: key });
  } catch {
    // ignore
  }
}

function purgeRemovedUavBusinessData({ key }) {
  const inspectClean = removeInspectTasksForUavKey(key);
  const flightClean = removeFlightLogForUavKey(key);
  const videoClean = removeTaskVideosForUavKey(key);
  return {
    inspectTasks: inspectClean.removed || 0,
    flightLog: Boolean(flightClean.removed),
    taskVideos: videoClean.removed || 0,
  };
}

function handleUavExtraMessage(metaFromUav, msg) {
    const k = getUavKey(metaFromUav);

    if (msg.type === 'robot_state' && msg.data) {
      const resolved = resolveConnectedUav({
        serialNumber: k,
        ip: metaFromUav.ip,
        port: metaFromUav.port,
      });
      if (resolved.state) {
        resolved.state.lastRobotState = {
          flight_mode: typeof msg.data.flight_mode === 'string' ? msg.data.flight_mode : '',
          mission_state: typeof msg.data.mission_state === 'string' ? msg.data.mission_state : '',
        };
      }
      taskOrchestrator.handleRobotState({ key: getUavKey(metaFromUav), data: msg.data });
      return;
    }

    if (msg.type === 'command_ack' && msg.data) {
      handleCommandAckFromUav(metaFromUav, msg);
      return;
    }

    if (msg.type === 'uav_alert' && msg.data && typeof msg.data === 'object') {
      const d = msg.data;
      const level = d.level === 'warning' || d.level === 'error' ? d.level : '';
      const code = typeof d.code === 'string' ? String(d.code).trim() : '';
      const message = typeof d.message === 'string' ? String(d.message).trim() : '';
      const active = d.active === true || d.active === false ? d.active : null;
      const timestamp = typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString();
      if (!level || !code || !message || active == null) {
        logger.warn(
          baseLogFields({
            uavKey: k,
            route: 'UAV_ALERT',
            status: 422,
            error: 'invalid_uav_alert',
          }),
          'Ignored invalid uav_alert payload',
        );
        return;
      }

      const normalizedData = {
        serialNumber: k || getUavKey(metaFromUav) || null,
        ip: String(metaFromUav.ip),
        port: String(metaFromUav.port),
        level,
        code,
        message,
        active,
        timestamp,
      };
      const { broadcast, logTransition } = uavAlertManager.processAlert(k, normalizedData);
      if (broadcast) {
        broadcastToClients({ type: 'uav_alert', data: normalizedData });
      }
      if (logTransition) {
        try {
          const ev = recordFlightLogEvent({
            uavKey: k,
            type: FLIGHT_LOG_EVENT_TYPES.uav_alert,
            level: level === 'error' ? 'error' : 'warn',
            ts: timestamp,
            payload: {
              level,
              code,
              message,
              active,
            },
          });
          if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
        } catch {
          // ignore
        }
      }
      return;
    }

    if (msg.type === 'pointcloud_chunk_binary' && msg.data) {
      pointcloudPipeline.queueMetadata(metaFromUav, msg.data);
      return;
    }

    if (msg.type === 'inspect_result' && msg.data) {
      const tid = typeof msg.data.taskId === 'string' ? msg.data.taskId : '';
      const process = typeof msg.data.process === 'string' ? msg.data.process : '';
      const resultStatus = taskStatusFromResultProcess(process);
      if (tid) {
        const sceneMeta = inspectTaskSceneStore.get(
          inspectTaskStoreKey(getUavKey(metaFromUav), tid),
        );
        if (sceneMeta) {
          void writeInspectTaskDetailFile(
            { ...sceneMeta, taskId: tid },
            {
              taskId: tid,
              scene_name: sceneMeta.sceneName,
              route_name: sceneMeta.routeName,
              exec_time: sceneMeta.execTime,
              status: resultStatus || 'failed',
              resultTimestamp:
                typeof msg.data.timestamp === 'string' ? msg.data.timestamp : new Date().toISOString(),
              pointcloud: '点云.pcd',
              ...visibleVideoDetailFields(),
              albumDir: '相册',
            },
          ).catch(() => {});
        }
        // Recording stop/mux is owned by taskOrchestrator terminal paths
        // (success / failed / cancelled / timeout), not duplicated here.
        taskOrchestrator.handleInspectResult({
          key: getUavKey(metaFromUav),
          taskId: tid,
          process,
          timestamp: typeof msg.data.timestamp === 'string' ? msg.data.timestamp : new Date().toISOString(),
        });
      }
      return;
    }

    if (msg.type === 'mapping_result' && msg.data && typeof msg.data === 'object') {
      const tid = typeof msg.data.taskId === 'string' ? msg.data.taskId : '';
      const process = typeof msg.data.process === 'string' ? msg.data.process : '';
      const timestamp = typeof msg.data.timestamp === 'string' ? msg.data.timestamp : new Date().toISOString();
      if (!tid || !tid.startsWith('TASK_MAPPING_')) {
        logger.warn(
          baseLogFields({
            uavKey: k,
            route: 'MAPPING_RESULT',
            status: 422,
            error: 'invalid_task_id',
            taskId: tid || undefined,
          }),
          'Ignored mapping_result with invalid taskId',
        );
        return;
      }
      if (!isResultProcess(process)) {
        logger.warn(
          baseLogFields({
            uavKey: k,
            route: 'MAPPING_RESULT',
            status: 422,
            error: 'invalid_process',
            taskId: tid,
            process: process || undefined,
          }),
          'Rejected mapping_result with invalid process',
        );
      }

      if (!taskOrchestrator.handleMappingResult({ key: k, taskId: tid, process, timestamp })) {
        logger.warn(
          baseLogFields({
            uavKey: k,
            route: 'MAPPING_RESULT',
            status: 404,
            error: 'mapping_task_not_found',
            taskId: tid,
          }),
          'mapping_result received but mapping task not found for UAV',
        );
      }
      return;
    }
}

function broadcastToClients(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(text);
    }
  }
}

uavAlertManager = createUavAlertManager({
  broadcastToClients,
  recordFlightLogEvent,
  flightLogEventType: FLIGHT_LOG_EVENT_TYPES.uav_alert,
  resolveUavEndpoint: (uavKeyStr) => {
    const state = uavConnectionManager.findUavStateBySerial(uavKeyStr);
    return {
      ip: (state && state.meta && state.meta.ip) || '',
      port: (state && state.meta && state.meta.port) || '',
    };
  },
});

// WebSocket server for web client connections
const wss = new WebSocket.Server({
  server,
  verifyClient(info, done) {
    if (!AUTH_TOKEN) {
      done(true);
      return;
    }
    const token = extractTokenFromRequest(info.req);
    if (!token) {
      done(false, 401, 'missing token');
      return;
    }
    if (token !== AUTH_TOKEN) {
      done(false, 401, 'unauthorized');
      return;
    }
    done(true);
  },
});

// Track connected web clients
const clients = new Set();

wss.on('connection', async (ws, req) => {
  clients.add(ws);
  pointcloudPipeline.addClient(ws);
  logger.info(baseLogFields({ route: 'WS_CLIENT_CONNECT', status: 200 }), 'WebSocket client connected');

  ws.send(JSON.stringify({ type: 'welcome', message: 'Connected to UAV server WebSocket' }));

  // Send stored UAV list so clients can render historical cards on load
  const withStatus = await uavConnectionManager.buildUavListPayload({ includeConnecting: false });
  if (withStatus.length > 0) {
    ws.send(
      JSON.stringify({
        type: 'uav_list',
        data: withStatus,
      }),
    );
  }

  // 重连/晚加入时回放当前仍处于 active 的 UAV 告警
  const activeAlerts = uavAlertManager.collectActiveUavAlertsForReplay();
  for (const alert of activeAlerts) {
    ws.send(JSON.stringify(alert));
  }

  ws.on('message', (data) => {
    const text = data.toString();
    logger.debug(baseLogFields({ route: 'WS_CLIENT_MESSAGE' }), 'Received from web client');

    let message;
    try {
      message = JSON.parse(text);
    } catch (e) {
      logger.warn(baseLogFields({ route: 'WS_CLIENT_MESSAGE', error: 'invalid_json' }), 'Ignore non-JSON message from web client');
      return;
    }

    if (message.type === 'add_uav' && message.data) {
      const { id, ip, port, serialNumber, secureMode } = message.data;
      void uavConnectionManager.registerUav({ id, ip, port, serialNumber, secureMode }).catch((error) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            type: 'uav_add_error',
            data: {
              id,
              ip,
              port,
              serialNumber: normalizeSerialNumber(serialNumber) || serialNumber,
              reason:
                error && (error.code || error.message)
                  ? String(error.code || error.message)
                  : 'add_failed',
            },
          }),
        );
      });
      return;
    }

    if (message.type === 'remove_uav' && message.data) {
      const { ip, port, purgeBusinessData, serialNumber } = message.data;
      if (!serialNumber && (!ip || !port)) {
        ws.send(
          JSON.stringify({
            type: 'uav_remove_error',
            data: { ip, port, serialNumber, reason: 'missing_fields' },
          }),
        );
        return;
      }
      void uavConnectionManager.removeUavFromFleet(
        {
          ip: ip != null ? String(ip) : '',
          port: port != null ? String(port) : '',
          id: message.data.id,
          serialNumber,
        },
        { purgeBusinessData: purgeBusinessData === true },
      ).then((result) => {
        if (!result.ok) {
          ws.send(
            JSON.stringify({
              type: 'uav_remove_error',
              data: {
                serialNumber: result.serialNumber || serialNumber || null,
                ip: String(ip || ''),
                port: String(port || ''),
                reason: result.error || 'remove_failed',
                busy: result.busy || null,
              },
            }),
          );
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'uav_remove_ack',
            data: {
              serialNumber: result.serialNumber,
              id: result.id,
              ip: result.ip,
              port: result.port,
              purged: Boolean(purgeBusinessData),
              purgeDetail: result.purged,
            },
          }),
        );
      });
      return;
    }

    if (pointcloudPipeline.handleClientMessage(ws, message)) return;

  });

  ws.on('close', () => {
    clients.delete(ws);
    pointcloudPipeline.removeClient(ws);
    logger.info(baseLogFields({ route: 'WS_CLIENT_DISCONNECT', status: 200 }), 'WebSocket client disconnected');
  });
});

// SPA fallback for React Router (BrowserRouter). Keep API/health routes untouched.
// Express 5 / path-to-regexp v6 doesn't accept `*` path, use a regex route instead.
// NOTE:
// - Web client routes include `/uav` (page), which conflicts with API prefix `/uav/...`.
// - Allow exact `/uav` (and `/library`) to fall back to index.html, but keep `/uav/...` and `/library/...` as APIs.
app.get(/^(?!\/(uav\/|library\/|health))(.*)/, (req, res, next) => {
  if (req.method !== 'GET') return next();
  if (!fs.existsSync(publicDir)) return next();
  res.sendFile(path.join(publicDir, 'index.html'), (err) => {
    if (err) next();
  });
});

app.use((err, req, res, next) => {
  const message = normalizeNonEmpty(err && err.message) || 'internal_error';
  if (res.headersSent) {
    const fields = requestLogFields(req, res);
    logger.error({ ...fields, error: message }, 'unhandled_error');
    return next(err);
  }
  res.locals.logError = message;
  res.status(500).json({ ok: false, error: 'internal_error' });
  const fields = requestLogFields(req, res);
  logger.error({ ...fields, error: message }, 'unhandled_error');
});

rehydrateInspectTaskStoreFromDisk();
rehydrateTaskVideoStoreFromDisk();
try {
  loadTailFromDisk();
} catch {
  // ignore flight-log rehydrate errors
}

function startServer(options = {}) {
  const host = options.host || HOST;
  const port = options.port != null ? options.port : PORT;
  if (server.listening) return Promise.resolve(server);
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('error', onError);
      reject(err);
    };
    server.on('error', onError);
    server.listen(port, host, async () => {
      server.off('error', onError);
      logger.info({
        requestId: null,
        uavKey: null,
        taskId: null,
        route: 'SERVER_STARTUP',
        status: 200,
        error: null,
        host,
        port: server.address() && typeof server.address() === 'object' ? server.address().port : port,
        tlsEnabled: Boolean(browserTls.enabled),
        uavSecureMode: UAV_SECURE_MODE,
      }, 'uav_server_listening');
      await cleanupStaleAtomicTmpFiles([runtimeDir], {
        minAgeMs: parsePositiveInt(process.env.ATOMIC_TMP_MIN_AGE_MS, 5000),
      });
      await reconcileAllSceneMetaAvailability();
      await uavConnectionManager.bootstrapStoredUavs();
      await bleProvisionManager.start();
      await startVideoStreamBackend();
      uavAlertManager.startSweep();
      registerGracefulShutdown();
      resolve(server);
    });
  });
}

function stopServer() {
  return new Promise((resolve) => {
    void bleProvisionManager.stop().finally(() => {
      void stopAllRecordings().finally(() => {
        void stopVideoStreamServer().finally(() => {
          uavConnectionManager.shutdown();
          commandAckTracker.dispose();
          taskOrchestrator.dispose();
          pointcloudPipeline.dispose();
          if (uavAlertManager) {
            uavAlertManager.stopSweep();
            uavAlertManager.clearAll();
          }
          const closeHttp = () => {
            if (!server.listening) return resolve();
            server.close(() => resolve());
          };
          if (wss) {
            wss.close(() => closeHttp());
          } else {
            closeHttp();
          }
        });
      });
    });
  });
}

let gracefulShutdownRegistered = false;

function registerGracefulShutdown() {
  if (gracefulShutdownRegistered) return;
  gracefulShutdownRegistered = true;

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(
      baseLogFields({ route: 'SERVER_SHUTDOWN', status: 100, error: null, signal }),
      `shutting down (${signal})`,
    );
    void stopServer().finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // Desktop shell on Windows cannot deliver SIGTERM to a child process.
  // The Electron host writes "shutdown" to stdin instead.
  if (process.env.UAV_DESKTOP === '1' && process.stdin && !process.stdin.destroyed) {
    process.stdin.setEncoding('utf8');
    let pending = '';
    process.stdin.on('data', (chunk) => {
      pending += chunk;
      if (!pending.includes('shutdown')) return;
      pending = '';
      shutdown('desktop');
    });
  }
}

function setMockUavConnection(meta, socket, status = 'success') {
  return uavConnectionManager.setMockUavConnection(meta, socket, status);
}

function emitUavMessage(meta, msg) {
  uavConnectionManager.emitUavMessage(meta, msg);
}

const MINIMAL_PCD_FOR_TEST = `VERSION .7
FIELDS x y z
SIZE 4 4 4
TYPE F F F
COUNT 1 1 1
WIDTH 1
HEIGHT 1
VIEWPOINT 0 0 0 1 0 0 0
POINTS 1
DATA ascii
0 0 0
`;

async function simulatePointcloudChunk(meta, { taskId, chunkIndex = 0, buffer }) {
  await pointcloudPipeline.simulateChunk(meta, {
    taskId,
    chunkIndex,
    buffer: buffer || Buffer.from(MINIMAL_PCD_FOR_TEST),
  });
}

function setTaskStopTimeoutMs(ms) {
  taskOrchestrator.setStopTimeoutMs(ms);
}

function clearTaskStopTimeoutOverride() {
  taskOrchestrator.clearStopTimeoutOverride();
}

function resetInMemoryState() {
  uavConnectionManager.reset();
  tailByUavKey.clear();
  videoStreamCache.clear();
  commandAckTracker.reset();
  taskOrchestrator.reset();
  inspectTaskSceneStore.clear();
  pointcloudPipeline.reset();
  if (uavAlertManager) uavAlertManager.clearAll();
  void stopAllRecordings();
  resetTaskVideoStoreForTests();
  clients.clear();
}

// - In tests: process.pkg is false and require.main !== module, so it won't auto-start.
// - In packaged executable: process.pkg is true, ensure it auto-starts.
if (process.pkg || require.main === module) {
  startServer().catch((err) => {
    logger.error({
      requestId: null,
      uavKey: null,
      taskId: null,
      route: 'SERVER_STARTUP',
      status: 500,
      error: err && err.message ? err.message : 'start_failed',
    }, 'failed_to_start_server');
    process.exitCode = 1;
  });
}

module.exports = {
  app,
  server,
  startServer,
  stopServer,
  __testHooks: {
    setMockUavConnection,
    resetInMemoryState,
    emitUavMessage,
    simulatePointcloudChunk,
    registerUav: uavConnectionManager.registerUav,
    bleProvisionManager,
    setTaskStopTimeoutMs,
    clearTaskStopTimeoutOverride,
    uavAlertManager,
  },
};

