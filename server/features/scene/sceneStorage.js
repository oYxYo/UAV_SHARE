const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { runtimeDir } = require('../../runtimePaths');

const SCENE_ROOT_DIR = path.join(runtimeDir, 'scene');
const SCENE_META_FILENAME = 'scene.meta.json';
const SCENE_META_SCHEMA_VERSION = 1;

function sanitizeSceneKey(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/\.pcd$/i, '');
  s = s.toLowerCase()
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || 'default_scene';
}

/** cmd_inspect 的 scene_name：保留原名，仅去掉 .pcd 后缀 */
function normalizeInspectSceneName(raw) {
  const s = String(raw || '').trim();
  if (!s) return s;
  return s.replace(/\.pcd$/i, '') || s;
}

function sceneDir(sceneKey) {
  return path.join(SCENE_ROOT_DIR, sanitizeSceneKey(sceneKey));
}

function sceneMetaPath(sceneKey) {
  return path.join(sceneDir(sceneKey), SCENE_META_FILENAME);
}

function scenePreviewDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'preview');
}

function sceneUavDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'uav');
}

function sceneRouteDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'route');
}

function sceneInspectTaskDir(sceneKey, taskId) {
  return path.join(sceneDir(sceneKey), 'inspect-result', String(taskId || 'unknown_task'));
}

/** 巡检点云分片：scene/<sceneKey>/inspect-result/<taskId>/pointcloud-chunks/ */
function sceneInspectPointcloudDir(sceneKey, taskId) {
  return path.join(sceneInspectTaskDir(sceneKey, taskId), 'pointcloud-chunks');
}

function sceneInspectPointcloudIndexPath(sceneKey, taskId) {
  return path.join(sceneInspectPointcloudDir(sceneKey, taskId), 'index.json');
}

function sceneInspectResultDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'inspect-result');
}

/** 建图点云分片：scene/<sceneKey>/preview/mapping-pointcloud/ */
function sceneMappingPointcloudDir(sceneKey) {
  return path.join(scenePreviewDir(sceneKey), 'mapping-pointcloud');
}

function sceneMappingIndexPath(sceneKey) {
  return path.join(scenePreviewDir(sceneKey), 'index.json');
}

function scenePreviewPcdPath(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  return path.join(scenePreviewDir(key), `${key}.pcd`);
}

function sceneUavPcdPath(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  return path.join(sceneUavDir(key), `${key}.pcd`);
}

/** 建图逐帧观测：scene/<key>/metadatas/ */
function sceneMetadatasDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'metadatas');
}

/** 优化输入：metadatas/metadata.csv 有内容。点云优化只读这份观测，不读任务点云。 */
async function hasSceneMetadatas(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  return fileHasContent(path.join(sceneMetadatasDir(key), 'metadata.csv'));
}

/** 优化结果：scene/<key>/refined/ */
function sceneRefinedDir(sceneKey) {
  return path.join(sceneDir(sceneKey), 'refined');
}

function sceneRefinedPcdPath(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  return path.join(sceneRefinedDir(key), `${key}.pcd`);
}

const VISIBLE_VIDEO_FILE = 'visible.mp4';
const INFRARED_VIDEO_FILE = 'infrared.mp4';
const LEGACY_VIDEO_FILE = '视频.mp4';

function normalizeVideoCamera(camera) {
  return camera === 'infrared' ? 'infrared' : 'visible';
}

function videoFileNameForCamera(camera) {
  return normalizeVideoCamera(camera) === 'infrared' ? INFRARED_VIDEO_FILE : VISIBLE_VIDEO_FILE;
}

function resolveTaskVideoOutput(sceneKey, taskId, camera = 'visible') {
  const safeSceneKey = sanitizeSceneKey(sceneKey);
  const safeTaskId = String(taskId || 'unknown_task');
  const videoFileName = videoFileNameForCamera(camera);
  if (safeTaskId.startsWith('TASK_INSPECT_')) {
    return {
      taskDir: sceneInspectTaskDir(safeSceneKey, safeTaskId),
      videoFileName,
    };
  }
  if (safeTaskId.startsWith('TASK_MAPPING_')) {
    return {
      taskDir: sceneDir(safeSceneKey),
      videoFileName,
    };
  }
  return {
    taskDir: path.join(sceneDir(safeSceneKey), 'tasks', safeTaskId),
    videoFileName,
  };
}

/** 建图录制视频：scene/<sceneKey>/visible.mp4 或 infrared.mp4 */
function sceneMappingVideoPath(sceneKey, camera = 'visible') {
  const key = sanitizeSceneKey(sceneKey);
  return path.join(sceneDir(key), videoFileNameForCamera(camera));
}

/**
 * 地面已有的 视频.mp4 改名为 visible.mp4。之后只认新文件名。
 * @returns {Promise<boolean>}
 */
async function migrateLegacyVideoFile(dir) {
  const visiblePath = path.join(dir, VISIBLE_VIDEO_FILE);
  const legacyPath = path.join(dir, LEGACY_VIDEO_FILE);
  if (await fileHasContent(visiblePath)) return false;
  if (!(await fileHasContent(legacyPath))) return false;
  await fsp.rename(legacyPath, visiblePath);
  return true;
}

async function migrateInspectTaskVideoDetail(taskDir) {
  await migrateLegacyVideoFile(taskDir);
  const detailPath = path.join(taskDir, '任务详情.json');
  if (!(await pathExists(detailPath))) return;
  let detail;
  try {
    detail = JSON.parse(await fsp.readFile(detailPath, 'utf8'));
  } catch {
    return;
  }
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
  if (typeof detail.visibleVideo === 'string' && detail.visibleVideo.trim()) {
    if (!Object.prototype.hasOwnProperty.call(detail, 'video')) return;
    delete detail.video;
  } else if (detail.video) {
    detail.visibleVideo = VISIBLE_VIDEO_FILE;
    delete detail.video;
  } else {
    return;
  }
  detail.updatedAt = new Date().toISOString();
  await fsp.writeFile(detailPath, JSON.stringify(detail, null, 2), 'utf8');
}

async function resolveMappingVideoPath(sceneKey, camera = 'visible') {
  const key = sanitizeSceneKey(sceneKey);
  const normalized = normalizeVideoCamera(camera);
  if (normalized === 'visible') {
    await migrateLegacyVideoFile(sceneDir(key));
  }
  const filePath = sceneMappingVideoPath(key, normalized);
  if (await fileHasContent(filePath)) return filePath;
  return null;
}

async function resolveStoredVideoPath(dir, camera = 'visible') {
  const normalized = normalizeVideoCamera(camera);
  if (normalized === 'visible') {
    await migrateInspectTaskVideoDetail(dir);
  }
  const filePath = path.join(dir, videoFileNameForCamera(normalized));
  if (await fileHasContent(filePath)) return filePath;
  return null;
}

function visibleVideoDetailFields() {
  return { visibleVideo: VISIBLE_VIDEO_FILE };
}

async function videoDetailFieldsForDir(dir) {
  const fields = visibleVideoDetailFields();
  if (await fileHasContent(path.join(dir, INFRARED_VIDEO_FILE))) {
    fields.infraredVideo = INFRARED_VIDEO_FILE;
  }
  return fields;
}

async function ensureDir(target) {
  await fsp.mkdir(target, { recursive: true });
}

async function pathExists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileHasContent(filePath) {
  try {
    const st = await fsp.stat(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function defaultSceneMeta(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  return {
    schemaVersion: SCENE_META_SCHEMA_VERSION,
    sceneKey: key,
    displayName: `${key}.pcd`,
    mission: { available: false },
    preview: { available: false },
  };
}

async function readSceneMeta(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const metaPath = sceneMetaPath(key);
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        ...defaultSceneMeta(key),
        ...parsed,
        sceneKey: key,
        mission: { ...defaultSceneMeta(key).mission, ...(parsed.mission || {}) },
        preview: { ...defaultSceneMeta(key).preview, ...(parsed.preview || {}) },
      };
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e;
  }
  return defaultSceneMeta(key);
}

async function writeSceneMeta(sceneKey, patch) {
  const key = sanitizeSceneKey(sceneKey);
  await ensureDir(sceneDir(key));
  const prev = await readSceneMeta(key);
  const next = {
    ...prev,
    ...patch,
    schemaVersion: SCENE_META_SCHEMA_VERSION,
    sceneKey: key,
    mission: { ...(prev.mission || {}), ...((patch && patch.mission) || {}) },
    preview: { ...(prev.preview || {}), ...((patch && patch.preview) || {}) },
  };
  const metaPath = sceneMetaPath(key);
  const tmp = `${metaPath}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, metaPath);
  return next;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function hasPreviewSceneData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  if (await fileHasContent(scenePreviewPcdPath(key))) return true;

  try {
    const indexRaw = await fsp.readFile(sceneMappingIndexPath(key), 'utf8');
    const index = JSON.parse(indexRaw);
    if (Array.isArray(index.chunks) && index.chunks.length > 0) return true;
  } catch {
    // ignore
  }

  try {
    const chunkDir = sceneMappingPointcloudDir(key);
    const names = await fsp.readdir(chunkDir);
    if (names.some((n) => String(n).toLowerCase().endsWith('.pcd'))) return true;
  } catch {
    // ignore
  }

  return false;
}

/** 建图名称查重：scene 目录已存在则不可再用该名称建图（含 mission / preview / route 等） */
async function hasMappingSceneData(sceneKey) {
  return pathExists(sceneDir(sceneKey));
}

async function hasMissionSceneData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const meta = await readSceneMeta(key);
  if (!meta.mission || meta.mission.available !== true) return false;
  const pcdPath = meta.mission.pcdPath
    ? path.join(sceneDir(key), String(meta.mission.pcdPath))
    : sceneUavPcdPath(key);
  return fileHasContent(pcdPath);
}

async function listSceneKeysOnDisk() {
  try {
    const names = await fsp.readdir(SCENE_ROOT_DIR);
    const keys = [];
    for (const name of names) {
      const full = path.join(SCENE_ROOT_DIR, name);
      try {
        const st = await fsp.stat(full);
        if (st.isDirectory()) keys.push(sanitizeSceneKey(name));
      } catch {
        // ignore
      }
    }
    return keys;
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw e;
  }
}

async function reconcileSceneMetaAvailability(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  if (!(await pathExists(sceneDir(key)))) return false;

  const meta = await readSceneMeta(key);
  const missionPcd = meta.mission?.pcdPath
    ? path.join(sceneDir(key), String(meta.mission.pcdPath))
    : sceneUavPcdPath(key);
  const missionOnDisk = await fileHasContent(missionPcd);
  const previewOnDisk = await hasPreviewSceneData(key);

  const patch = {};
  if (meta.mission?.available === true && !missionOnDisk) {
    patch.mission = { available: false };
  }
  if (meta.preview?.available === true && !previewOnDisk) {
    patch.preview = { available: false };
  }
  if (previewOnDisk && meta.preview?.available !== true) {
    patch.preview = {
      available: true,
      origin: meta.preview?.origin || 'ws_mapping',
      updatedAt: meta.preview?.updatedAt || new Date().toISOString(),
      pcdPath: meta.preview?.pcdPath || `preview/${key}.pcd`,
    };
  }

  if (Object.keys(patch).length === 0) return false;
  await writeSceneMeta(key, patch);
  return true;
}

async function reconcileAllSceneMetaAvailability() {
  const keys = await listSceneKeysOnDisk();
  let count = 0;
  for (const key of keys) {
    if (await reconcileSceneMetaAvailability(key)) count += 1;
  }
  return count;
}

async function summarizeScene(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  await reconcileSceneMetaAvailability(key);
  const meta = await readSceneMeta(key);
  const missionPcd = meta.mission?.pcdPath
    ? path.join(sceneDir(key), String(meta.mission.pcdPath))
    : sceneUavPcdPath(key);
  const previewPcd = meta.preview?.pcdPath
    ? path.join(sceneDir(key), String(meta.preview.pcdPath))
    : scenePreviewPcdPath(key);

  let missionPcdSize = null;
  let previewPcdSize = null;
  let refinedPcdSize = null;
  const refinedPcd = sceneRefinedPcdPath(key);
  try {
    if (await fileHasContent(missionPcd)) {
      missionPcdSize = (await fsp.stat(missionPcd)).size;
    }
  } catch {
    // ignore
  }
  try {
    if (await hasPreviewSceneData(key) && (await fileHasContent(previewPcd))) {
      previewPcdSize = (await fsp.stat(previewPcd)).size;
    }
  } catch {
    // ignore
  }
  try {
    if (await fileHasContent(refinedPcd)) {
      refinedPcdSize = (await fsp.stat(refinedPcd)).size;
    }
  } catch {
    // ignore
  }

  let mappingVideo = { available: false, size: null, updatedAt: null };
  let mappingInfraredVideo = { available: false, size: null, updatedAt: null };
  try {
    await migrateLegacyVideoFile(sceneDir(key));
    const videoPath = sceneMappingVideoPath(key, 'visible');
    const st = await fsp.stat(videoPath);
    if (st.isFile() && st.size > 0) {
      mappingVideo = {
        available: true,
        size: st.size,
        updatedAt: st.mtime.toISOString(),
      };
    }
  } catch {
    // ignore missing video
  }
  try {
    const infraredPath = sceneMappingVideoPath(key, 'infrared');
    const st = await fsp.stat(infraredPath);
    if (st.isFile() && st.size > 0) {
      mappingInfraredVideo = {
        available: true,
        size: st.size,
        updatedAt: st.mtime.toISOString(),
      };
    }
  } catch {
    // ignore missing infrared video
  }

  const missionAvailable = Boolean(meta.mission?.available);
  const previewAvailable = Boolean(meta.preview?.available);

  return {
    sceneKey: key,
    displayName: meta.displayName || `${key}.pcd`,
    mission: {
      available: missionAvailable,
      origin: meta.mission?.origin || null,
      syncedAt: meta.mission?.syncedAt || null,
      uavKey: meta.mission?.uavKey || null,
      pcdSize: missionPcdSize,
    },
    preview: {
      available: previewAvailable,
      origin: meta.preview?.origin || null,
      mappingTaskId: meta.preview?.mappingTaskId || null,
      updatedAt: meta.preview?.updatedAt || null,
      pcdSize: previewPcdSize,
    },
    refined: {
      available: refinedPcdSize != null,
      pcdSize: refinedPcdSize,
    },
    metadatas: {
      available: await hasSceneMetadatas(key),
    },
    mappingVideo,
    mappingInfraredVideo,
  };
}

async function listScenesByRole(role) {
  const keys = await listSceneKeysOnDisk();
  const summaries = await Promise.all(keys.map((k) => summarizeScene(k)));
  const normalizedRole = String(role || 'all').toLowerCase();
  if (normalizedRole === 'mission') {
    return summaries.filter((s) => s.mission.available);
  }
  if (normalizedRole === 'route') {
    return summaries.filter((s) => s.refined.available || s.mission.available);
  }
  if (normalizedRole === 'preview') {
    return summaries.filter((s) => s.preview.available);
  }
  return summaries.filter((s) => s.mission.available || s.preview.available || s.refined.available);
}

async function resolvePreviewPcdPath(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  if (await fileHasContent(scenePreviewPcdPath(key))) return scenePreviewPcdPath(key);
  return null;
}

async function resolveMissionPcdPath(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  if (await fileHasContent(sceneRefinedPcdPath(key))) return sceneRefinedPcdPath(key);
  if (!(await hasMissionSceneData(key))) return null;
  const meta = await readSceneMeta(key);
  const custom = meta.mission?.pcdPath ? path.join(sceneDir(key), String(meta.mission.pcdPath)) : null;
  if (custom && (await fileHasContent(custom))) return custom;
  if (await fileHasContent(sceneUavPcdPath(key))) return sceneUavPcdPath(key);
  return null;
}

async function updatePreviewMetaFromMapping(sceneKey, { mappingTaskId } = {}) {
  const key = sanitizeSceneKey(sceneKey);
  const hasPreview = await hasPreviewSceneData(key);
  return writeSceneMeta(key, {
    displayName: `${key}.pcd`,
    preview: {
      available: hasPreview,
      origin: 'ws_mapping',
      mappingTaskId: mappingTaskId || null,
      updatedAt: new Date().toISOString(),
      pcdPath: `preview/${key}.pcd`,
    },
  });
}

async function updatePreviewMetaFromUpload(sceneKey, { displayName } = {}) {
  const key = sanitizeSceneKey(sceneKey);
  const hasPreview = await hasPreviewSceneData(key);
  return writeSceneMeta(key, {
    displayName: displayName || `${key}.pcd`,
    preview: {
      available: hasPreview,
      origin: 'manual_upload',
      updatedAt: new Date().toISOString(),
      pcdPath: `preview/${key}.pcd`,
    },
  });
}

/** 清空目录内全部条目，目录本身保留（不存在则创建空目录） */
async function emptyDirectoryContents(dirPath) {
  if (await pathExists(dirPath)) {
    const names = await fsp.readdir(dirPath);
    await Promise.all(
      names.map((name) => fsp.rm(path.join(dirPath, name), { recursive: true, force: true })),
    );
  }
  await ensureDir(dirPath);
}

/**
 * 删除预览点云：移除整个 preview/ 目录，保留场景根目录 visible.mp4 等其它文件。
 * @returns {Promise<{ sceneKey: string, mode: 'preview', summary: object }>}
 */
async function deleteScenePreviewData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }

  await fsp.rm(scenePreviewDir(key), { recursive: true, force: true });
  await writeSceneMeta(key, {
    preview: {
      available: false,
      origin: null,
      mappingTaskId: null,
      updatedAt: new Date().toISOString(),
      pcdPath: null,
      pcdSize: null,
      pcdSha256: null,
    },
  });

  return {
    sceneKey: key,
    mode: 'preview',
    summary: await summarizeScene(key),
  };
}

/**
 * 删除任务点云：清空 uav/ 下全部内容，并移除 meta 中指向的任务 PCD（若在 uav/ 外）。
 * @returns {Promise<{ sceneKey: string, mode: 'mission', summary: object }>}
 */
async function deleteSceneMissionData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }

  const meta = await readSceneMeta(key);
  await emptyDirectoryContents(sceneUavDir(key));

  const customRel = meta.mission?.pcdPath ? String(meta.mission.pcdPath) : '';
  if (customRel) {
    const customAbs = path.resolve(path.join(root, customRel));
    const rootResolved = path.resolve(root);
    const rel = path.relative(rootResolved, customAbs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const underUav = rel === 'uav' || rel.startsWith(`uav${path.sep}`) || rel.startsWith('uav/');
      if (!underUav && (await pathExists(customAbs))) {
        await fsp.rm(customAbs, { force: true });
      }
    }
  }

  await writeSceneMeta(key, {
    mission: {
      available: false,
      origin: null,
      syncedAt: null,
      uavKey: null,
      pcdPath: null,
      pcdSize: null,
      pcdSha256: null,
    },
  });

  return {
    sceneKey: key,
    mode: 'mission',
    summary: await summarizeScene(key),
  };
}

/**
 * 删除优化点云：移除整个 refined/ 目录，保留任务点云、预览点云与 metadatas。
 * @returns {Promise<{ sceneKey: string, mode: 'refined', summary: object }>}
 */
async function deleteSceneRefinedData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }
  await fsp.rm(sceneRefinedDir(key), { recursive: true, force: true });
  return {
    sceneKey: key,
    mode: 'refined',
    summary: await summarizeScene(key),
  };
}

/**
 * 删除建图原始观测：移除整个 metadatas/ 目录，保留点云与航线。
 * @returns {Promise<{ sceneKey: string, mode: 'metadatas', summary: object }>}
 */
async function deleteSceneMetadatasData(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }
  await fsp.rm(sceneMetadatasDir(key), { recursive: true, force: true });
  return {
    sceneKey: key,
    mode: 'metadatas',
    summary: await summarizeScene(key),
  };
}

/**
 * 删除整个场景目录（含航线、巡检结果、建图视频、meta 等）。
 * @returns {Promise<{ sceneKey: string, mode: 'all' }>}
 */
async function deleteSceneDirectory(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }
  await fsp.rm(root, { recursive: true, force: true });
  return { sceneKey: key, mode: 'all' };
}

/**
 * 仅删除场景下巡检归档目录 scene/<key>/inspect-result/（保留点云、航线、视频等）。
 * @returns {Promise<{ sceneKey: string, mode: 'inspect', removedTaskIds: string[] }>}
 */
async function deleteSceneInspectArchives(sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const root = sceneDir(key);
  if (!(await pathExists(root))) {
    const err = new Error('scene_not_found');
    err.code = 'scene_not_found';
    throw err;
  }
  const inspectRoot = sceneInspectResultDir(key);
  const removedTaskIds = [];
  if (await pathExists(inspectRoot)) {
    try {
      const names = await fsp.readdir(inspectRoot);
      for (const name of names) {
        if (String(name).startsWith('TASK_INSPECT_')) removedTaskIds.push(String(name));
      }
    } catch {
      // ignore
    }
    await fsp.rm(inspectRoot, { recursive: true, force: true });
  }
  return { sceneKey: key, mode: 'inspect', removedTaskIds };
}

/**
 * 删除单次巡检归档目录。
 * @returns {Promise<{ sceneKey: string, inspectTaskId: string }>}
 */
async function deleteInspectArchive(sceneKey, inspectTaskId) {
  const key = sanitizeSceneKey(sceneKey);
  const tid = String(inspectTaskId || '').trim();
  if (!tid.startsWith('TASK_INSPECT_')) {
    const err = new Error('invalid_inspect_taskId');
    err.code = 'invalid_inspect_taskId';
    throw err;
  }
  const taskDir = sceneInspectTaskDir(key, tid);
  if (!(await pathExists(taskDir))) {
    const err = new Error('inspect_archive_not_found');
    err.code = 'inspect_archive_not_found';
    throw err;
  }
  await fsp.rm(taskDir, { recursive: true, force: true });
  return { sceneKey: key, inspectTaskId: tid };
}

/**
 * 扫描磁盘上的巡检归档（不依赖 UAV 任务索引）。
 * @param {{ sceneKey?: string }} [filter]
 * @returns {Promise<Array<object>>}
 */
async function listInspectArchives(filter = {}) {
  const filterKey = filter.sceneKey ? sanitizeSceneKey(filter.sceneKey) : '';
  const keys = filterKey ? [filterKey] : await listSceneKeysOnDisk();
  const out = [];

  for (const sceneKey of keys) {
    const inspectRoot = sceneInspectResultDir(sceneKey);
    if (!(await pathExists(inspectRoot))) continue;
    let names = [];
    try {
      names = await fsp.readdir(inspectRoot);
    } catch {
      continue;
    }
    const meta = await readSceneMeta(sceneKey);
    for (const name of names) {
      const inspectTaskId = String(name || '');
      if (!inspectTaskId.startsWith('TASK_INSPECT_')) continue;
      const taskDir = path.join(inspectRoot, inspectTaskId);
      let st;
      try {
        st = await fsp.stat(taskDir);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;

      let detail = {};
      const detailPath = path.join(taskDir, '任务详情.json');
      try {
        if (await pathExists(detailPath)) {
          detail = JSON.parse(await fsp.readFile(detailPath, 'utf8')) || {};
        }
      } catch {
        detail = {};
      }

      const pcdName =
        typeof detail.pointcloud === 'string' && detail.pointcloud.trim()
          ? detail.pointcloud.trim()
          : '点云.pcd';
      await migrateInspectTaskVideoDetail(taskDir);
      const hasPcd = await fileHasContent(path.join(taskDir, pcdName));
      const hasVideo = await fileHasContent(path.join(taskDir, VISIBLE_VIDEO_FILE));
      const hasInfraredVideo = await fileHasContent(path.join(taskDir, INFRARED_VIDEO_FILE));
      const createdAt =
        (typeof detail.createdAt === 'string' && detail.createdAt) ||
        (typeof detail.updatedAt === 'string' && detail.updatedAt) ||
        (st.mtime ? new Date(st.mtime).toISOString() : null);

      out.push({
        sceneKey,
        displayName: meta.displayName || `${sceneKey}.pcd`,
        inspectTaskId,
        scene_name:
          (typeof detail.scene_name === 'string' && detail.scene_name) ||
          meta.displayName ||
          sceneKey,
        route_name: typeof detail.route_name === 'string' ? detail.route_name : null,
        status: typeof detail.status === 'string' ? detail.status : null,
        createdAt,
        hasPcd,
        hasVideo,
        hasInfraredVideo,
      });
    }
  }

  out.sort((a, b) => {
    const ta = Date.parse(a.createdAt || '') || 0;
    const tb = Date.parse(b.createdAt || '') || 0;
    return tb - ta;
  });
  return out;
}

/**
 * @param {string} sceneKey
 * @param {'all'|'preview'|'mission'|'refined'|'metadatas'|'inspect'} mode
 */
async function deleteSceneByMode(sceneKey, mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (normalized === 'preview') return deleteScenePreviewData(sceneKey);
  if (normalized === 'mission') return deleteSceneMissionData(sceneKey);
  if (normalized === 'refined') return deleteSceneRefinedData(sceneKey);
  if (normalized === 'metadatas') return deleteSceneMetadatasData(sceneKey);
  if (normalized === 'inspect') return deleteSceneInspectArchives(sceneKey);
  if (normalized === 'all') return deleteSceneDirectory(sceneKey);
  const err = new Error('invalid_delete_mode');
  err.code = 'invalid_delete_mode';
  throw err;
}

module.exports = {
  SCENE_ROOT_DIR,
  SCENE_META_FILENAME,
  sanitizeSceneKey,
  normalizeInspectSceneName,
  sceneDir,
  sceneMetaPath,
  scenePreviewDir,
  sceneUavDir,
  sceneRouteDir,
  sceneInspectTaskDir,
  sceneInspectPointcloudDir,
  sceneInspectPointcloudIndexPath,
  sceneInspectResultDir,
  sceneMappingPointcloudDir,
  sceneMappingIndexPath,
  scenePreviewPcdPath,
  sceneUavPcdPath,
  sceneMetadatasDir,
  hasSceneMetadatas,
  sceneRefinedDir,
  sceneRefinedPcdPath,
  VISIBLE_VIDEO_FILE,
  INFRARED_VIDEO_FILE,
  normalizeVideoCamera,
  videoFileNameForCamera,
  resolveTaskVideoOutput,
  sceneMappingVideoPath,
  resolveMappingVideoPath,
  resolveStoredVideoPath,
  migrateLegacyVideoFile,
  visibleVideoDetailFields,
  videoDetailFieldsForDir,
  ensureDir,
  pathExists,
  fileHasContent,
  readSceneMeta,
  writeSceneMeta,
  sha256File,
  hasPreviewSceneData,
  hasMappingSceneData,
  hasMissionSceneData,
  listSceneKeysOnDisk,
  reconcileSceneMetaAvailability,
  reconcileAllSceneMetaAvailability,
  summarizeScene,
  listScenesByRole,
  resolvePreviewPcdPath,
  resolveMissionPcdPath,
  updatePreviewMetaFromMapping,
  updatePreviewMetaFromUpload,
  emptyDirectoryContents,
  deleteScenePreviewData,
  deleteSceneMissionData,
  deleteSceneDirectory,
  deleteSceneInspectArchives,
  deleteInspectArchive,
  listInspectArchives,
  deleteSceneByMode,
};
