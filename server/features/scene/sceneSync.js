'use strict';

const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');
const { registerRouteInManifest } = require('../library/libraryRoutes');
const {
  sanitizeSceneKey,
  sceneUavDir,
  sceneRouteDir,
  sceneInspectResultDir,
  sceneDir,
  sceneUavPcdPath,
  sceneMetadatasDir,
  sceneRefinedDir,
  sceneRefinedPcdPath,
  sceneMappingVideoPath,
  ensureDir,
  readSceneMeta,
  writeSceneMeta,
  listSceneKeysOnDisk,
  fileHasContent,
} = require('./sceneStorage');
const {
  SCENE_SYNC_CONCURRENCY,
  mapLimit,
  syncFileIfChanged,
  compareFileIfChanged,
  syncMissionPcdFromSource,
  compareMissionPcdFromSource,
  isRefinedScenePcd,
  syncInspectTaskDirectory,
  compareInspectTaskDirectory,
  isInspectPcdSha256Record,
} = require('./sceneSyncFileOps');
const {
  ensureLoaded: ensureFingerprintLoaded,
  getPreviewCache,
  setPreviewCache,
} = require('./sceneSyncFingerprint');

/** UAV 机载场景根目录：\\{ip}\uav_data\scenes */
function uavNetworkSceneRoot(ip) {
  const host = String(ip || '').trim();
  if (!host) return null;
  return `\\\\${host}\\uav_data\\scenes`;
}

function uavNetworkDataRoot(ip) {
  const host = String(ip || '').trim();
  if (!host) return null;
  return `\\\\${host}\\uav_data`;
}

async function pathAccessible(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function checkUavNetworkMount(ip) {
  const dataRoot = uavNetworkDataRoot(ip);
  const sceneRoot = uavNetworkSceneRoot(ip);
  if (!dataRoot || !sceneRoot) {
    return { reachable: false, dataRoot: null, sceneRoot: null, error: 'invalid_ip' };
  }
  const dataOk = await pathAccessible(dataRoot);
  const sceneOk = dataOk ? await pathAccessible(sceneRoot) : false;
  return {
    reachable: sceneOk,
    dataRoot,
    sceneRoot,
    error: sceneOk ? null : dataOk ? 'scene_folder_missing' : 'network_unreachable',
  };
}

async function findUavScenePcdFile(sceneFolderPath, sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const preferred = path.join(sceneFolderPath, `${key}.pcd`);
  if (await pathAccessible(preferred)) {
    const st = await fsp.stat(preferred);
    if (st.isFile() && st.size > 0) return preferred;
  }

  let names = [];
  try {
    names = await fsp.readdir(sceneFolderPath);
  } catch {
    return null;
  }

  const pcdFiles = [];
  for (const name of names) {
    if (!String(name).toLowerCase().endsWith('.pcd')) continue;
    const full = path.join(sceneFolderPath, name);
    try {
      const st = await fsp.stat(full);
      if (st.isFile() && st.size > 0) pcdFiles.push({ full, size: st.size, name });
    } catch {
      // ignore
    }
  }
  if (pcdFiles.length === 0) return null;
  pcdFiles.sort((a, b) => b.size - a.size);
  return pcdFiles[0].full;
}

async function copyFileAtomic(src, dest) {
  await ensureDir(path.dirname(dest));
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
  await fsp.copyFile(src, tmp);
  await fsp.rm(dest, { force: true });
  await fsp.rename(tmp, dest);
}

const MAPPING_VIDEO_FILES = [
  { camera: 'visible', fileName: 'visible.mp4' },
  { camera: 'infrared', fileName: 'infrared.mp4' },
];

/** UAV 场景根目录建图视频：\\ip\uav_data\scenes\<key>\visible.mp4 或 infrared.mp4 */
function uavMappingVideoPath(uavSceneFolder, camera = 'visible') {
  const fileName = camera === 'infrared' ? 'infrared.mp4' : 'visible.mp4';
  return path.join(uavSceneFolder, fileName);
}

/**
 * 对比建图视频是否需要同步（不写盘）。
 * @returns {{ action: 'added'|'updated', size: number, camera: string, fileName: string } | null}
 */
async function compareMappingVideoFromUav(uavSceneFolder, sceneKey, camera = 'visible') {
  const normalized = camera === 'infrared' ? 'infrared' : 'visible';
  const src = uavMappingVideoPath(uavSceneFolder, normalized);
  if (!(await fileHasContent(src))) return null;
  const dest = sceneMappingVideoPath(sceneKey, normalized);
  try {
    const cmp = await compareFileIfChanged(src, dest);
    if (cmp.action === 'skipped') return null;
    const file = MAPPING_VIDEO_FILES.find((item) => item.camera === normalized);
    return { action: cmp.action, size: cmp.size, camera: normalized, fileName: file.fileName };
  } catch {
    return null;
  }
}

/**
 * 同步建图视频到本机 scene/<key>/visible.mp4 或 infrared.mp4
 * @returns {'copied'|'skipped'}
 */
async function syncMappingVideoFromUav(uavSceneFolder, sceneKey, camera = 'visible') {
  const normalized = camera === 'infrared' ? 'infrared' : 'visible';
  const src = uavMappingVideoPath(uavSceneFolder, normalized);
  if (!(await fileHasContent(src))) return 'skipped';
  const dest = sceneMappingVideoPath(sceneKey, normalized);
  await ensureDir(path.dirname(dest));
  return syncFileIfChanged(src, dest, copyFileAtomic);
}

function mappingVideoFilesFromSelection(selection) {
  if (!selection) return MAPPING_VIDEO_FILES.map((item) => item.fileName);
  if (Array.isArray(selection.mappingVideoFiles)) return selection.mappingVideoFiles;
  if (selection.includeMappingVideo) return ['visible.mp4'];
  return [];
}

async function syncSelectedMappingVideos(uavSceneFolder, sceneKey, fileNames) {
  let action = 'skipped';
  for (const fileName of fileNames) {
    const camera = fileName === 'infrared.mp4' ? 'infrared' : 'visible';
    const result = await syncMappingVideoFromUav(uavSceneFolder, sceneKey, camera);
    if (result === 'copied') action = 'copied';
  }
  return action;
}

async function listMappingVideoChanges(uavSceneFolder, sceneKey) {
  const items = [];
  for (const file of MAPPING_VIDEO_FILES) {
    const mappingVideo = await compareMappingVideoFromUav(uavSceneFolder, sceneKey, file.camera);
    if (!mappingVideo) continue;
    items.push({
      id: file.camera === 'infrared' ? `${sceneKey}::mappingVideo::infrared` : `${sceneKey}::mappingVideo`,
      sceneKey,
      kind: 'mappingVideo',
      action: mappingVideo.action,
      label: file.fileName,
      relPath: file.fileName,
      size: mappingVideo.size,
    });
  }
  return items;
}

/** 同步 \\ip\uav_data\scenes\<key>\inspect-result\ 下各巡检任务归档 */
async function syncInspectResultsFromUav(uavSceneFolder, sceneKey, options = {}) {
  const key = sanitizeSceneKey(sceneKey);
  const srcRoot = path.join(uavSceneFolder, 'inspect-result');
  const destRoot = sceneInspectResultDir(key);
  const totals = { tasks: 0, copied: 0, skipped: 0, failed: 0 };
  const allowInspect = options.allowInspectRelPaths instanceof Set ? options.allowInspectRelPaths : null;

  if (!(await pathAccessible(srcRoot))) return totals;

  let entries = [];
  try {
    entries = await fsp.readdir(srcRoot);
  } catch {
    return totals;
  }

  const taskDirs = [];
  for (const entry of entries) {
    const srcTaskDir = path.join(srcRoot, entry);
    try {
      const st = await fsp.stat(srcTaskDir);
      if (st.isDirectory()) taskDirs.push({ entry, srcTaskDir });
    } catch {
      totals.failed += 1;
    }
  }

  const taskStatsList = await mapLimit(taskDirs, SCENE_SYNC_CONCURRENCY, async ({ entry, srcTaskDir }) => {
    const destTaskDir = path.join(destRoot, entry);
    const allowRel = allowInspect
      ? new Set(
          [...allowInspect]
            .filter((p) => p === entry || p.startsWith(`${entry}/`))
            .map((p) => (p === entry ? '' : p.slice(entry.length + 1)))
            .filter(Boolean),
        )
      : null;
    if (allowInspect && (!allowRel || allowRel.size === 0)) {
      return { copied: 0, skipped: 0, failed: 0 };
    }
    return syncInspectTaskDirectory(srcTaskDir, destTaskDir, copyFileAtomic, {
      allowRelPaths: allowRel || undefined,
    });
  });

  totals.tasks = taskDirs.length;
  for (const taskStats of taskStatsList) {
    totals.copied += taskStats.copied;
    totals.skipped += taskStats.skipped;
    totals.failed += taskStats.failed;
  }

  return totals;
}

async function compareInspectResultsFromUav(uavSceneFolder, sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  const srcRoot = path.join(uavSceneFolder, 'inspect-result');
  const destRoot = sceneInspectResultDir(key);
  const toCopy = [];

  if (!(await pathAccessible(srcRoot))) return toCopy;

  let entries = [];
  try {
    entries = await fsp.readdir(srcRoot);
  } catch {
    return toCopy;
  }

  for (const entry of entries) {
    const srcTaskDir = path.join(srcRoot, entry);
    try {
      const st = await fsp.stat(srcTaskDir);
      if (!st.isDirectory()) continue;
    } catch {
      continue;
    }
    const destTaskDir = path.join(destRoot, entry);
    const cmp = await compareInspectTaskDirectory(srcTaskDir, destTaskDir);
    for (const file of cmp.toCopy) {
      toCopy.push({
        relPath: `${entry}/${file.relPath}`.replace(/\\/g, '/'),
        action: file.action,
        size: file.size,
      });
    }
  }

  return toCopy;
}

async function syncRoutesFromUav(uavSceneFolder, sceneKey, options = {}) {
  const srcRoute = path.join(uavSceneFolder, 'route');
  const destRoute = sceneRouteDir(sceneKey);
  if (!(await pathAccessible(srcRoute))) return 0;

  await ensureDir(destRoute);
  let names = [];
  try {
    names = await fsp.readdir(srcRoute);
  } catch {
    return 0;
  }

  let jsonNames = names.filter((name) => String(name).toLowerCase().endsWith('.json'));
  if (Array.isArray(options.allowRouteNames)) {
    const allow = new Set(options.allowRouteNames);
    jsonNames = jsonNames.filter((name) => allow.has(name));
  }
  let copied = 0;

  const outcomes = await mapLimit(jsonNames, SCENE_SYNC_CONCURRENCY, async (name) => {
    const src = path.join(srcRoute, name);
    const dest = path.join(destRoute, name);
    try {
      const st = await fsp.stat(src);
      if (!st.isFile()) return 'skip';
      const action = await syncFileIfChanged(src, dest, copyFileAtomic);
      if (action === 'copied' && String(name).toLowerCase().endsWith('.route.json')) {
        await registerRouteInManifest({
          sceneKey,
          fileName: name,
          filePath: dest,
          source: 'uav_wired_sync',
        }).catch(() => {});
      }
      return action === 'copied' ? 'copied' : 'skipped';
    } catch {
      return 'failed';
    }
  });

  copied = outcomes.filter((o) => o === 'copied').length;
  return copied;
}

async function compareRoutesFromUav(uavSceneFolder, sceneKey) {
  const srcRoute = path.join(uavSceneFolder, 'route');
  const destRoute = sceneRouteDir(sceneKey);
  const toCopy = [];
  if (!(await pathAccessible(srcRoute))) return toCopy;

  let names = [];
  try {
    names = await fsp.readdir(srcRoute);
  } catch {
    return toCopy;
  }

  const jsonNames = names.filter((name) => String(name).toLowerCase().endsWith('.json'));
  const outcomes = await mapLimit(jsonNames, SCENE_SYNC_CONCURRENCY, async (name) => {
    const src = path.join(srcRoute, name);
    const dest = path.join(destRoute, name);
    try {
      const st = await fsp.stat(src);
      if (!st.isFile()) return null;
      const cmp = await compareFileIfChanged(src, dest);
      if (cmp.action === 'skipped') return null;
      return { fileName: name, action: cmp.action, size: cmp.size };
    } catch {
      return null;
    }
  });

  for (const item of outcomes) {
    if (item) toCopy.push(item);
  }
  return toCopy;
}

async function directoryHasAnyFile(dir) {
  let names = [];
  try {
    names = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of names) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() && (await directoryHasAnyFile(path.join(dir, entry.name)))) return true;
  }
  return false;
}

async function remoteMetadatasDirExists(sceneFolderPath) {
  try {
    const st = await fsp.stat(path.join(sceneFolderPath, 'metadatas'));
    return st.isDirectory();
  } catch {
    return false;
  }
}

/** 本机没有 metadatas/，或目录里没有任何文件时，同步列表只给出文件夹名。 */
async function metadatasPullItem(sceneKey, sceneFolderPath) {
  const key = sanitizeSceneKey(sceneKey);
  if (!(await remoteMetadatasDirExists(sceneFolderPath))) return null;
  const dest = sceneMetadatasDir(key);
  let destExists = false;
  try {
    destExists = (await fsp.stat(dest)).isDirectory();
  } catch {
    destExists = false;
  }
  if (destExists && (await directoryHasAnyFile(dest))) return null;
  return {
    id: `${key}::metadatas`,
    sceneKey: key,
    kind: 'metadatas',
    action: destExists ? 'updated' : 'added',
    label: 'metadatas/',
    relPath: 'metadatas',
  };
}

async function syncMetadatasFromUav(sceneFolderPath, sceneKey) {
  const key = sanitizeSceneKey(sceneKey);
  if (!(await remoteMetadatasDirExists(sceneFolderPath))) return 'skipped';
  const dest = sceneMetadatasDir(key);
  if (await directoryHasAnyFile(dest)) return 'skipped';
  await ensureDir(path.dirname(dest));
  await fsp.cp(path.join(sceneFolderPath, 'metadatas'), dest, { recursive: true });
  return 'copied';
}

async function readPcdShaRecord(jsonPath) {
  try {
    const parsed = JSON.parse(await fsp.readFile(jsonPath, 'utf8'));
    const sha256 = String(parsed && parsed.sha256 || '').trim().toLowerCase();
    const size = Number(parsed && parsed.size);
    if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isFinite(size)) return null;
    return { sha256, size };
  } catch {
    return null;
  }
}

/** 机载校验与本机 refined 校验一致时，这份点云就是已备份的优化结果。 */
async function matchesLocalRefined(sceneKey, srcPcd) {
  const local = await readPcdShaRecord(`${sceneRefinedPcdPath(sceneKey)}.sha256.json`);
  const remote = await readPcdShaRecord(`${srcPcd}.sha256.json`);
  if (!local || !remote) return false;
  return local.sha256 === remote.sha256 && local.size === remote.size;
}

async function scenePcdPullItem(sceneKey, srcPcd) {
  const key = sanitizeSceneKey(sceneKey);
  if (await isRefinedScenePcd(srcPcd)) return null;
  if (await matchesLocalRefined(key, srcPcd)) return null;
  const destPcd = sceneUavPcdPath(key);
  const prev = await readSceneMeta(key);
  const pcdCmp = await compareMissionPcdFromSource({ srcPcd, destPcd, prev });
  if (pcdCmp.action === 'skipped') return null;
  return {
    id: `${key}::pcd`,
    sceneKey: key,
    kind: 'pcd',
    action: pcdCmp.action,
    label: path.basename(srcPcd),
    size: pcdCmp.pcdSize,
  };
}

async function syncScenePcdFromUav({
  srcPcd,
  sceneKey,
  sceneFolderPath,
  syncSessionId,
  uavKey,
  uavId,
}) {
  const key = sanitizeSceneKey(sceneKey);
  if ((await isRefinedScenePcd(srcPcd)) || (await matchesLocalRefined(key, srcPcd))) {
    const st = await fsp.stat(srcPcd);
    return { action: 'skipped', pcdSha256: null, pcdSize: st.size };
  }
  const destPcd = sceneUavPcdPath(key);
  await ensureDir(sceneUavDir(key));
  const prev = await readSceneMeta(key);
  const pcdResult = await syncMissionPcdFromSource({
    srcPcd,
    destPcd,
    prev,
    copyFile: copyFileAtomic,
  });
  await writeMissionMetaFromSync({
    sceneKey: key,
    srcPcd,
    sceneFolderPath,
    syncSessionId,
    uavKey,
    uavId,
    pcdSha256: pcdResult.pcdSha256,
    pcdSize: pcdResult.pcdSize,
  });
  return pcdResult;
}

async function backupRefinedPcd(sceneKey, destPcd) {
  const key = sanitizeSceneKey(sceneKey);
  const srcPcd = sceneRefinedPcdPath(key);
  const srcRecord = await readPcdShaRecord(`${srcPcd}.sha256.json`);
  const destRecord = await readPcdShaRecord(`${destPcd}.sha256.json`);
  if (srcRecord && destRecord && srcRecord.sha256 === destRecord.sha256 && srcRecord.size === destRecord.size) {
    return { action: 'skipped', size: srcRecord.size };
  }
  await ensureDir(path.dirname(destPcd));
  if (await fileHasContent(srcPcd)) {
    await syncFileIfChanged(srcPcd, destPcd, copyFileAtomic);
  }
  const srcJson = `${srcPcd}.sha256.json`;
  if (await fileHasContent(srcJson)) {
    await copyFileAtomic(srcJson, `${destPcd}.sha256.json`);
  }
  const vynorSrc = path.join(sceneRefinedDir(key), 'vynor');
  try {
    const vynorStat = await fsp.stat(vynorSrc);
    if (vynorStat.isDirectory()) {
      const vynorDest = path.join(path.dirname(destPcd), 'vynor');
      await fsp.rm(vynorDest, { recursive: true, force: true });
      await fsp.cp(vynorSrc, vynorDest, { recursive: true });
    }
  } catch {
    // 优化结果可以还没有 vynor
  }
  let size = srcRecord ? srcRecord.size : 0;
  try {
    size = (await fsp.stat(srcPcd)).size;
  } catch {
    // keep record size
  }
  return { action: destRecord ? 'updated' : 'added', size };
}

async function writeMissionMetaFromSync({
  sceneKey,
  srcPcd,
  sceneFolderPath,
  syncSessionId,
  uavKey,
  uavId,
  pcdSha256,
  pcdSize,
}) {
  const key = sanitizeSceneKey(sceneKey);
  const displayName = path.basename(srcPcd).toLowerCase().endsWith('.pcd')
    ? path.basename(srcPcd)
    : `${key}.pcd`;

  await writeSceneMeta(key, {
    displayName,
    mission: {
      available: true,
      origin: 'uav_wired_sync',
      syncedAt: new Date().toISOString(),
      uavKey,
      uavId: uavId || null,
      pcdPath: `uav/${key}.pcd`,
      pcdSha256,
      pcdSize,
      syncSessionId,
      uavSourcePath: sceneFolderPath,
    },
  });
}

/**
 * 从 \\ip\uav_data\scenes 同步单个场景到 server/scene/<key>/uav/
 * @param {object} [selection] 勾选过滤；缺省表示同步该场景全部变更
 * @param {boolean} [selection.includePcd]
 * @param {boolean} [selection.includeMappingVideo]
 * @param {string[]|null} [selection.routeNames] null=全部；[]=不同步航线
 * @param {string[]|null} [selection.inspectRelPaths] null=全部；[]=不同步归档
 */
async function syncOneSceneFromUav({ ip, port, uavId, sceneKey, sceneFolderPath, syncSessionId, selection }) {
  const key = sanitizeSceneKey(sceneKey);
  const uavKey = `${String(ip).trim()}:${String(port).trim()}`;
  const includePcd = selection ? Boolean(selection.includePcd) : true;
  const includeMetadatas = selection ? Boolean(selection.includeMetadatas) : true;
  const includeMappingVideo = selection ? Boolean(selection.includeMappingVideo) : true;
  const routeNames = selection && 'routeNames' in selection ? selection.routeNames : null;
  const inspectRelPaths =
    selection && 'inspectRelPaths' in selection ? selection.inspectRelPaths : null;

  const srcPcd = await findUavScenePcdFile(sceneFolderPath, key);
  let pcdResult = { action: 'skipped', pcdSha256: null, pcdSize: 0 };

  if (includePcd) {
    if (!srcPcd) {
      return { ok: false, sceneKey: key, error: 'pcd_not_found' };
    }
    pcdResult = await syncScenePcdFromUav({
      srcPcd,
      sceneKey: key,
      sceneFolderPath,
      syncSessionId,
      uavKey,
      uavId,
    });
  }

  let metadatasAction = 'skipped';
  if (includeMetadatas) {
    metadatasAction = await syncMetadatasFromUav(sceneFolderPath, key);
  }

  const routesCopied =
    routeNames && routeNames.length === 0
      ? 0
      : await syncRoutesFromUav(sceneFolderPath, key, {
          allowRouteNames: Array.isArray(routeNames) ? routeNames : undefined,
        });

  const mappingVideoAction = await syncSelectedMappingVideos(
    sceneFolderPath,
    key,
    mappingVideoFilesFromSelection(
      selection ? { ...selection, includeMappingVideo } : null,
    ),
  );

  const inspectResults =
    inspectRelPaths && inspectRelPaths.length === 0
      ? { tasks: 0, copied: 0, skipped: 0, failed: 0 }
      : await syncInspectResultsFromUav(sceneFolderPath, key, {
          allowInspectRelPaths: Array.isArray(inspectRelPaths)
            ? new Set(inspectRelPaths.map((p) => String(p).replace(/\\/g, '/')))
            : undefined,
        });

  let action = pcdResult.action;
  if (action === 'skipped' && (mappingVideoAction === 'copied' || metadatasAction === 'copied')) {
    action = 'updated';
  }

  return {
    ok: true,
    sceneKey: key,
    action,
    routesCopied,
    mappingVideoAction,
    inspectResults,
    pcdSize: pcdResult.pcdSize,
  };
}

async function previewOneSceneFromUav({ sceneKey, sceneFolderPath }) {
  const key = sanitizeSceneKey(sceneKey);
  const items = [];
  const srcPcd = await findUavScenePcdFile(sceneFolderPath, key);
  if (!srcPcd) {
    return { ok: false, sceneKey: key, error: 'pcd_not_found', items: [] };
  }

  const pcdItem = await scenePcdPullItem(key, srcPcd);
  if (pcdItem) items.push(pcdItem);

  const metadatasItem = await metadatasPullItem(key, sceneFolderPath);
  if (metadatasItem) items.push(metadatasItem);

  const routes = await compareRoutesFromUav(sceneFolderPath, key);
  for (const route of routes) {
    items.push({
      id: `${key}::route::${route.fileName}`,
      sceneKey: key,
      kind: 'route',
      action: route.action,
      label: `route/${route.fileName}`,
      relPath: route.fileName,
      size: route.size,
    });
  }

  items.push(...(await listMappingVideoChanges(sceneFolderPath, key)));

  const inspectFiles = await compareInspectResultsFromUav(sceneFolderPath, key);
  for (const file of inspectFiles) {
    items.push({
      id: `${key}::inspect::${file.relPath}`,
      sceneKey: key,
      kind: 'inspect',
      action: file.action,
      label: `inspect-result/${file.relPath}`,
      relPath: file.relPath,
      size: file.size,
    });
  }

  return { ok: true, sceneKey: key, items };
}

function classifySceneSyncResult(result, added, updated, skipped, errors) {
  if (!result.ok) {
    errors.push({ sceneKey: result.sceneKey, error: result.error || 'sync_failed' });
    return;
  }
  if (result.action === 'added') added.push(result.sceneKey);
  else if (result.action === 'updated') updated.push(result.sceneKey);
  else skipped.push(result.sceneKey);
}

function emptySyncPayload(extra = {}) {
  return {
    ok: false,
    added: [],
    updated: [],
    skipped: [],
    errors: [],
    inspectResults: { tasks: 0, copied: 0, skipped: 0, failed: 0 },
    ...extra,
  };
}

function buildSelectionMap(selectedItems) {
  if (!Array.isArray(selectedItems) || selectedItems.length === 0) return null;
  /** @type {Map<string, { includePcd: boolean, includeMetadatas: boolean, includeMappingVideo: boolean, mappingVideoFiles: string[], routeNames: string[], inspectRelPaths: string[] }>} */
  const map = new Map();
  for (const raw of selectedItems) {
    if (!raw || typeof raw !== 'object') continue;
    const sceneKey = sanitizeSceneKey(raw.sceneKey || '');
    if (!sceneKey) continue;
    const kind = String(raw.kind || '').trim();
    if (!map.has(sceneKey)) {
      map.set(sceneKey, {
        includePcd: false,
        includeMetadatas: false,
        includeMappingVideo: false,
        mappingVideoFiles: [],
        routeNames: [],
        inspectRelPaths: [],
      });
    }
    const entry = map.get(sceneKey);
    if (kind === 'pcd') {
      entry.includePcd = true;
    } else if (kind === 'metadatas') {
      entry.includeMetadatas = true;
    } else if (kind === 'mappingVideo') {
      entry.includeMappingVideo = true;
      const rel = typeof raw.relPath === 'string' ? raw.relPath.replace(/\\/g, '/').trim() : '';
      const base = path.basename(rel);
      entry.mappingVideoFiles.push(base === 'infrared.mp4' ? 'infrared.mp4' : 'visible.mp4');
    } else if (kind === 'route') {
      const name = typeof raw.relPath === 'string' ? raw.relPath.trim() : '';
      if (name) entry.routeNames.push(name);
    } else if (kind === 'inspect') {
      const rel = typeof raw.relPath === 'string' ? raw.relPath.replace(/\\/g, '/').trim() : '';
      if (rel) entry.inspectRelPaths.push(rel);
    }
  }
  return map;
}

async function listUavSceneEntries(sceneRoot) {
  let entries = [];
  try {
    entries = await fsp.readdir(sceneRoot);
  } catch (e) {
    const err = new Error('read_scene_root_failed');
    err.cause = e;
    throw err;
  }

  const folderEntries = [];
  const flatPcdEntries = [];
  const folderKeys = new Set();

  for (const entry of entries) {
    const folderPath = path.join(sceneRoot, entry);
    try {
      const st = await fsp.stat(folderPath);
      if (st.isDirectory()) {
        const sceneKey = sanitizeSceneKey(entry);
        if (sceneKey) {
          folderEntries.push({ sceneKey, folderPath });
          folderKeys.add(sceneKey);
        }
      }
    } catch {
      // ignore
    }
  }

  for (const entry of entries) {
    if (!String(entry).toLowerCase().endsWith('.pcd')) continue;
    const filePath = path.join(sceneRoot, entry);
    try {
      const st = await fsp.stat(filePath);
      if (!st.isFile() || st.size <= 0) continue;
    } catch {
      continue;
    }
    const sceneKey = sanitizeSceneKey(entry);
    if (!sceneKey || folderKeys.has(sceneKey)) continue;
    flatPcdEntries.push({ sceneKey, filePath });
  }

  return { folderEntries, flatPcdEntries };
}

/**
 * 扫描并对比 \\ip\uav_data\scenes，返回需新增/覆盖的文件列表（不写盘）。
 */
async function previewScenesFromUavNetworkShare({ ip }) {
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) {
    return emptySyncPayload({
      error: mount.error || 'network_unreachable',
      mount,
      changes: [],
    });
  }

  let listed;
  try {
    listed = await listUavSceneEntries(mount.sceneRoot);
  } catch {
    return emptySyncPayload({
      error: 'read_scene_root_failed',
      mount,
      changes: [],
      errors: [{ error: 'read_failed' }],
    });
  }

  const changes = [];
  const skipped = [];
  const errors = [];

  const folderResults = await mapLimit(
    listed.folderEntries,
    SCENE_SYNC_CONCURRENCY,
    async ({ sceneKey, folderPath }) => {
      try {
        return await previewOneSceneFromUav({ sceneKey, sceneFolderPath: folderPath });
      } catch (e) {
        return { ok: false, sceneKey, error: e && e.message ? e.message : 'sync_failed', items: [] };
      }
    },
  );

  for (const result of folderResults) {
    if (!result.ok) {
      errors.push({ sceneKey: result.sceneKey, error: result.error || 'sync_failed' });
      continue;
    }
    if (result.items.length === 0) skipped.push(result.sceneKey);
    else changes.push(...result.items);
  }

  const syncedKeys = new Set([
    ...listed.folderEntries.map((e) => e.sceneKey),
    ...skipped,
    ...errors.map((e) => e.sceneKey).filter(Boolean),
  ]);

  const flatResults = await mapLimit(
    listed.flatPcdEntries.filter((e) => !syncedKeys.has(e.sceneKey)),
    SCENE_SYNC_CONCURRENCY,
    async ({ sceneKey, filePath }) => {
      try {
        const items = [];
        const pcdItem = await scenePcdPullItem(sceneKey, filePath);
        if (pcdItem) items.push(pcdItem);
        const inspectFiles = await compareInspectResultsFromUav(
          path.join(mount.sceneRoot, sceneKey),
          sceneKey,
        );
        for (const file of inspectFiles) {
          items.push({
            id: `${sceneKey}::inspect::${file.relPath}`,
            sceneKey,
            kind: 'inspect',
            action: file.action,
            label: `inspect-result/${file.relPath}`,
            relPath: file.relPath,
            size: file.size,
          });
        }
        items.push(
          ...(await listMappingVideoChanges(path.join(mount.sceneRoot, sceneKey), sceneKey)),
        );
        return { ok: true, sceneKey, items };
      } catch (e) {
        return { ok: false, sceneKey, error: e && e.message ? e.message : 'sync_failed', items: [] };
      }
    },
  );

  for (const result of flatResults) {
    if (!result.ok) {
      errors.push({ sceneKey: result.sceneKey, error: result.error || 'sync_failed' });
      continue;
    }
    if (result.items.length === 0) skipped.push(result.sceneKey);
    else changes.push(...result.items);
  }

  return {
    ok: true,
    mount,
    changes,
    skipped,
    errors,
  };
}

/**
 * 扫描 \\ip\uav_data\scenes 并同步场景。
 * @param {object} [options]
 * @param {Array<{ sceneKey: string, kind: string, relPath?: string }>} [options.selectedItems]
 *        勾选的文件；缺省表示同步全部变更（与旧行为一致）
 */
async function syncScenesFromUavNetworkShare({ ip, port, uavId, selectedItems }) {
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) {
    return emptySyncPayload({
      error: mount.error || 'network_unreachable',
      mount,
    });
  }

  const selectionMap = buildSelectionMap(selectedItems);
  if (Array.isArray(selectedItems)) {
    if (selectedItems.length === 0 || !selectionMap || selectionMap.size === 0) {
      return {
        ok: true,
        syncSessionId: crypto.randomUUID(),
        mount,
        added: [],
        updated: [],
        skipped: [],
        errors: [],
        inspectResults: { tasks: 0, copied: 0, skipped: 0, failed: 0 },
      };
    }
  }

  const syncSessionId = crypto.randomUUID();
  let listed;
  try {
    listed = await listUavSceneEntries(mount.sceneRoot);
  } catch (e) {
    return emptySyncPayload({
      error: 'read_scene_root_failed',
      mount,
      errors: [{ error: e && e.message ? e.message : 'read_failed' }],
    });
  }

  const added = [];
  const updated = [];
  const skipped = [];
  const errors = [];
  const inspectResults = { tasks: 0, copied: 0, skipped: 0, failed: 0 };

  const mergeInspectResults = (partial) => {
    if (!partial) return;
    inspectResults.tasks += partial.tasks || 0;
    inspectResults.copied += partial.copied || 0;
    inspectResults.skipped += partial.skipped || 0;
    inspectResults.failed += partial.failed || 0;
  };

  const shouldSyncScene = (sceneKey) => !selectionMap || selectionMap.has(sceneKey);

  const folderEntries = listed.folderEntries.filter((e) => shouldSyncScene(e.sceneKey));
  const folderResults = await mapLimit(folderEntries, SCENE_SYNC_CONCURRENCY, async ({ sceneKey, folderPath }) => {
    try {
      const selection = selectionMap ? selectionMap.get(sceneKey) : undefined;
      return await syncOneSceneFromUav({
        ip,
        port,
        uavId,
        sceneKey,
        sceneFolderPath: folderPath,
        syncSessionId,
        selection,
      });
    } catch (e) {
      return { ok: false, sceneKey, error: e && e.message ? e.message : 'sync_failed' };
    }
  });

  for (const result of folderResults) {
    classifySceneSyncResult(result, added, updated, skipped, errors);
    if (result.ok) mergeInspectResults(result.inspectResults);
  }

  const syncedKeys = new Set([...added, ...updated, ...skipped]);

  const flatPcdEntries = listed.flatPcdEntries.filter(
    (e) => shouldSyncScene(e.sceneKey) && !syncedKeys.has(e.sceneKey),
  );

  const flatResults = await mapLimit(flatPcdEntries, SCENE_SYNC_CONCURRENCY, async ({ sceneKey, filePath }) => {
    try {
      const selection = selectionMap ? selectionMap.get(sceneKey) : undefined;
      const includePcd = selection ? selection.includePcd : true;
      const mappingVideoFiles = mappingVideoFilesFromSelection(selection);
      let action = 'skipped';
      let pcdSize = 0;

      if (includePcd) {
        const pcdResult = await syncScenePcdFromUav({
          srcPcd: filePath,
          sceneKey,
          sceneFolderPath: filePath,
          syncSessionId,
          uavKey: `${String(ip).trim()}:${String(port).trim()}`,
          uavId,
        });
        action = pcdResult.action;
        pcdSize = pcdResult.pcdSize;
      }

      const mappingVideoAction = await syncSelectedMappingVideos(
        path.join(mount.sceneRoot, sceneKey),
        sceneKey,
        mappingVideoFiles,
      );
      if (action === 'skipped' && mappingVideoAction === 'copied') {
        action = 'updated';
      }

      const inspectRelPaths = selection ? selection.inspectRelPaths : null;
      const inspectPartial =
        inspectRelPaths && inspectRelPaths.length === 0
          ? { tasks: 0, copied: 0, skipped: 0, failed: 0 }
          : await syncInspectResultsFromUav(path.join(mount.sceneRoot, sceneKey), sceneKey, {
              allowInspectRelPaths: Array.isArray(inspectRelPaths)
                ? new Set(inspectRelPaths.map((p) => String(p).replace(/\\/g, '/')))
                : undefined,
            });

      return {
        ok: true,
        sceneKey,
        action,
        mappingVideoAction,
        inspectResults: inspectPartial,
        pcdSize,
      };
    } catch (e) {
      return { ok: false, sceneKey, error: e && e.message ? e.message : 'sync_failed' };
    }
  });

  for (const result of flatResults) {
    classifySceneSyncResult(result, added, updated, skipped, errors);
    if (result.ok) mergeInspectResults(result.inspectResults);
  }

  return {
    ok: true,
    syncSessionId,
    mount,
    added,
    updated,
    skipped,
    errors,
    inspectResults,
  };
}

/**
 * 本机优化点云：scene/<key>/refined/<key>.pcd
 * 远端目标：\\ip\uav_data\scenes\<key>\<key>.pcd
 */
function uavNetworkScenePcdPath(ip, sceneKey) {
  const root = uavNetworkSceneRoot(ip);
  const key = sanitizeSceneKey(sceneKey);
  if (!root || !key) return null;
  return path.join(root, key, `${key}.pcd`);
}

/**
 * 对比本机 refined/<key>.pcd.sha256.json 与机载同名校验，只列出需覆盖的优化点云（不写盘）。
 */
async function previewScenesPushToUavNetworkShare({ ip }) {
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) {
    return {
      ok: false,
      error: mount.error || 'network_unreachable',
      mount,
      changes: [],
      skipped: [],
      errors: [],
    };
  }

  const keys = await listSceneKeysOnDisk();
  const changes = [];
  const skipped = [];
  const errors = [];

  const results = await mapLimit(keys, SCENE_SYNC_CONCURRENCY, async (rawKey) => {
    const sceneKey = sanitizeSceneKey(rawKey);
    if (!sceneKey) return null;
    const srcJson = `${sceneRefinedPcdPath(sceneKey)}.sha256.json`;
    try {
      if (!(await fileHasContent(srcJson))) {
        return { kind: 'skip-empty', sceneKey };
      }
      const destPcd = uavNetworkScenePcdPath(ip, sceneKey);
      if (!destPcd) return { kind: 'error', sceneKey, error: 'invalid_ip' };
      const srcRecord = await readPcdShaRecord(srcJson);
      const destRecord = await readPcdShaRecord(`${destPcd}.sha256.json`);
      if (srcRecord && destRecord && srcRecord.sha256 === destRecord.sha256 && srcRecord.size === destRecord.size) {
        return { kind: 'skipped', sceneKey };
      }
      return {
        kind: 'change',
        item: {
          id: `${sceneKey}::pcd`,
          sceneKey,
          kind: 'pcd',
          action: destRecord ? 'updated' : 'added',
          label: `${sceneKey}/${sceneKey}.pcd`,
          size: srcRecord ? srcRecord.size : undefined,
        },
      };
    } catch (e) {
      return {
        kind: 'error',
        sceneKey,
        error: e && e.message ? e.message : 'compare_failed',
      };
    }
  });

  for (const result of results) {
    if (!result) continue;
    if (result.kind === 'change') changes.push(result.item);
    else if (result.kind === 'skipped') skipped.push(result.sceneKey);
    else if (result.kind === 'error') {
      errors.push({ sceneKey: result.sceneKey, error: result.error || 'compare_failed' });
    }
  }

  return {
    ok: true,
    mount,
    changes,
    skipped,
    errors,
  };
}

/**
 * 将本机 scene/<key>/refined/ 备份到 \\ip\uav_data\scenes\<key>\。
 * 只比较两侧 <key>.pcd.sha256.json；不一致时覆盖点云、校验文件，并连同 vynor/。
 * @param {string[]} [sceneKeys] 勾选的场景；缺省表示推送 preview 中全部需变更项（调用方应传入勾选列表）
 */
async function pushScenesToUavNetworkShare({ ip, sceneKeys }) {
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) {
    return {
      ok: false,
      error: mount.error || 'network_unreachable',
      mount,
      syncSessionId: null,
      added: [],
      updated: [],
      skipped: [],
      errors: [],
    };
  }

  const syncSessionId = crypto.randomUUID();
  const selected =
    Array.isArray(sceneKeys) && sceneKeys.length > 0
      ? [...new Set(sceneKeys.map((k) => sanitizeSceneKey(k)).filter(Boolean))]
      : null;

  if (Array.isArray(sceneKeys) && (!selected || selected.length === 0)) {
    return {
      ok: true,
      syncSessionId,
      mount,
      added: [],
      updated: [],
      skipped: [],
      errors: [],
    };
  }

  const keys = selected || (await listSceneKeysOnDisk());
  const added = [];
  const updated = [];
  const skipped = [];
  const errors = [];

  const outcomes = await mapLimit(keys, SCENE_SYNC_CONCURRENCY, async (rawKey) => {
    const sceneKey = sanitizeSceneKey(rawKey);
    if (!sceneKey) return null;
    const srcPcd = sceneRefinedPcdPath(sceneKey);
    try {
      if (!(await fileHasContent(srcPcd))) {
        if (selected) {
          return { ok: false, sceneKey, error: 'refined_pcd_not_found' };
        }
        return { ok: true, sceneKey, action: 'skipped-empty' };
      }
      const destPcd = uavNetworkScenePcdPath(ip, sceneKey);
      if (!destPcd) return { ok: false, sceneKey, error: 'invalid_ip' };

      const backedUp = await backupRefinedPcd(sceneKey, destPcd);
      if (backedUp.action === 'skipped') {
        return { ok: true, sceneKey, action: 'skipped' };
      }
      return { ok: true, sceneKey, action: backedUp.action };
    } catch (e) {
      return { ok: false, sceneKey, error: e && e.message ? e.message : 'push_failed' };
    }
  });

  for (const result of outcomes) {
    if (!result) continue;
    if (!result.ok) {
      errors.push({ sceneKey: result.sceneKey, error: result.error || 'push_failed' });
      continue;
    }
    if (result.action === 'added') added.push(result.sceneKey);
    else if (result.action === 'updated') updated.push(result.sceneKey);
    else if (result.action === 'skipped') skipped.push(result.sceneKey);
  }

  return {
    ok: true,
    syncSessionId,
    mount,
    added,
    updated,
    skipped,
    errors,
  };
}

function ipv4FromUavKey(uavKey) {
  const raw = String(uavKey || '').trim();
  const match = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(raw);
  return match ? match[1] : null;
}

async function resolveRefinedBackupIp(sceneKey, ip) {
  const explicit = String(ip || '').trim();
  if (explicit) return explicit;
  const meta = await readSceneMeta(sceneKey);
  return ipv4FromUavKey(meta && meta.mission && meta.mission.uavKey);
}

/**
 * 优化结束后探测 \\ip\uav_data\scenes。可达时把本机 refined 点云、sha256.json 和 vynor/ 备份到机载同名目录。
 * 不可达或没有无人机地址时不写盘。
 */
async function backupRefinedSceneToUav({ sceneKey, ip }) {
  const key = sanitizeSceneKey(sceneKey);
  const targetIp = await resolveRefinedBackupIp(key, ip);
  if (!key || !targetIp) {
    return { reachable: false, action: null, error: 'no_uav' };
  }
  const result = await pushScenesToUavNetworkShare({ ip: targetIp, sceneKeys: [key] });
  if (!result || result.ok === false) {
    return {
      reachable: false,
      action: null,
      error: (result && result.error) || 'network_unreachable',
    };
  }
  const failed = Array.isArray(result.errors)
    ? result.errors.find((item) => item && item.sceneKey === key)
    : null;
  if (failed) {
    return { reachable: true, action: null, error: failed.error || 'backup_failed' };
  }
  let action = 'skipped';
  if (Array.isArray(result.added) && result.added.includes(key)) action = 'added';
  else if (Array.isArray(result.updated) && result.updated.includes(key)) action = 'updated';
  return { reachable: true, action, error: null };
}

const previewInflight = new Map();

function dedupePreview(key, run) {
  const existing = previewInflight.get(key);
  if (existing) return existing;
  const pending = Promise.resolve()
    .then(run)
    .finally(() => {
      if (previewInflight.get(key) === pending) previewInflight.delete(key);
    });
  previewInflight.set(key, pending);
  return pending;
}

async function statFileRecord(filePath) {
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile() || st.size <= 0) return null;
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

async function walkFingerprintLines(dir, prefix, lines) {
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch {
    lines.push(`${prefix}\tmissing`);
    return;
  }
  names.sort((a, b) => String(a).localeCompare(String(b)));
  if (!names.length) {
    lines.push(`${prefix}\tempty`);
    return;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    let st;
    try {
      st = await fsp.stat(full);
    } catch {
      lines.push(`${prefix}/${name}\tmissing`);
      continue;
    }
    if (st.isDirectory()) {
      if (String(name).toLowerCase() === 'metadatas') {
        lines.push(`${prefix}/${name}\tdir`);
        continue;
      }
      await walkFingerprintLines(full, `${prefix}/${name}`, lines);
      continue;
    }
    if (!st.isFile()) continue;
    lines.push(`${prefix}/${name}\t${st.size}\t${Math.round(st.mtimeMs)}`);
  }
}

async function buildPullPreviewSignature(ip) {
  await ensureFingerprintLoaded();
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) return null;
  let listed;
  try {
    listed = await listUavSceneEntries(mount.sceneRoot);
  } catch {
    return null;
  }
  const lines = [`root\t${listed.folderEntries.length}\t${listed.flatPcdEntries.length}`];
  const folderLines = await mapLimit(listed.folderEntries, SCENE_SYNC_CONCURRENCY, async (entry) => {
    const part = [];
    await walkFingerprintLines(entry.folderPath, `remote/${entry.sceneKey}`, part);
    await walkFingerprintLines(sceneDir(entry.sceneKey), `local/${entry.sceneKey}`, part);
    const hasMeta = await directoryHasAnyFile(sceneMetadatasDir(entry.sceneKey));
    part.push(`local-metadatas/${entry.sceneKey}\t${hasMeta ? 'files' : 'empty'}`);
    return part;
  });
  for (const part of folderLines) lines.push(...part);
  for (const entry of listed.flatPcdEntries) {
    const remoteStat = await statFileRecord(entry.filePath);
    lines.push(
      remoteStat
        ? `flat/${entry.sceneKey}\t${remoteStat.size}\t${Math.round(remoteStat.mtimeMs)}`
        : `flat/${entry.sceneKey}\tmissing`,
    );
    const localStat = await statFileRecord(sceneUavPcdPath(entry.sceneKey));
    lines.push(
      localStat
        ? `flat-local/${entry.sceneKey}\t${localStat.size}\t${Math.round(localStat.mtimeMs)}`
        : `flat-local/${entry.sceneKey}\tmissing`,
    );
  }
  lines.sort();
  return lines.join('\n');
}

async function buildPushPreviewSignature(ip) {
  await ensureFingerprintLoaded();
  const mount = await checkUavNetworkMount(ip);
  if (!mount.reachable || !mount.sceneRoot) return null;
  const keys = (await listSceneKeysOnDisk()).map((key) => sanitizeSceneKey(key)).filter(Boolean);
  const parts = await mapLimit(keys, SCENE_SYNC_CONCURRENCY, async (sceneKey) => {
    const lines = [];
    const srcStat = await statFileRecord(`${sceneRefinedPcdPath(sceneKey)}.sha256.json`);
    lines.push(
      srcStat
        ? `local/${sceneKey}\t${srcStat.size}\t${Math.round(srcStat.mtimeMs)}`
        : `local/${sceneKey}\tmissing`,
    );
    const destStat = await statFileRecord(`${uavNetworkScenePcdPath(ip, sceneKey)}.sha256.json`);
    lines.push(
      destStat
        ? `remote/${sceneKey}\t${destStat.size}\t${Math.round(destStat.mtimeMs)}`
        : `remote/${sceneKey}\tmissing`,
    );
    return lines;
  });
  const lines = [`keys\t${keys.length}`];
  for (const part of parts) lines.push(...part);
  lines.sort();
  return lines.join('\n');
}

function omitListedPcdSha256Records(result) {
  if (!result || !Array.isArray(result.changes)) return result;
  const changes = result.changes.filter(
    (item) => !item || item.kind !== 'inspect' || !isInspectPcdSha256Record(item.relPath || item.label || ''),
  );
  if (changes.length === result.changes.length) return result;
  return { ...result, changes };
}

async function previewPullCached(ip) {
  const key = `pull:${String(ip || '').trim()}`;
  return dedupePreview(key, async () => {
    const signature = await buildPullPreviewSignature(ip);
    const cached = signature ? getPreviewCache(ip, 'pull') : null;
    if (cached && cached.signature === signature) {
      return { ...omitListedPcdSha256Records(cached.result), cacheHit: true };
    }
    const result = await previewScenesFromUavNetworkShare({ ip });
    if (signature && result.ok) await setPreviewCache(ip, 'pull', signature, omitListedPcdSha256Records(result));
    return { ...omitListedPcdSha256Records(result), cacheHit: false };
  });
}

async function previewPushCached(ip) {
  const key = `push:${String(ip || '').trim()}`;
  return dedupePreview(key, async () => {
    const signature = await buildPushPreviewSignature(ip);
    const cached = signature ? getPreviewCache(ip, 'push') : null;
    if (cached && cached.signature === signature) {
      return { ...cached.result, cacheHit: true };
    }
    const result = await previewScenesPushToUavNetworkShare({ ip });
    if (signature && result.ok) await setPreviewCache(ip, 'push', signature, result);
    return { ...result, cacheHit: false };
  });
}

async function warmSceneSyncCache(ip) {
  let pull;
  try {
    pull = await previewPullCached(ip);
  } catch (error) {
    return {
      ok: false,
      pull: 'error',
      push: 'skipped',
      error: error && error.message ? error.message : 'preview_failed',
    };
  }
  if (!pull || pull.ok === false) {
    return {
      ok: false,
      pull: 'error',
      push: 'skipped',
      error: (pull && pull.error) || 'preview_failed',
    };
  }
  let push;
  try {
    push = await previewPushCached(ip);
  } catch (error) {
    return {
      ok: false,
      pull: pull.cacheHit ? 'fresh' : 'updated',
      push: 'error',
      error: error && error.message ? error.message : 'preview_failed',
    };
  }
  if (!push || push.ok === false) {
    return {
      ok: false,
      pull: pull.cacheHit ? 'fresh' : 'updated',
      push: 'error',
      error: (push && push.error) || 'preview_failed',
    };
  }
  return {
    ok: true,
    pull: pull.cacheHit ? 'fresh' : 'updated',
    push: push.cacheHit ? 'fresh' : 'updated',
  };
}

module.exports = {
  uavNetworkSceneRoot,
  uavNetworkDataRoot,
  uavNetworkScenePcdPath,
  checkUavNetworkMount,
  previewScenesFromUavNetworkShare,
  previewPullCached,
  syncScenesFromUavNetworkShare,
  previewScenesPushToUavNetworkShare,
  previewPushCached,
  warmSceneSyncCache,
  pushScenesToUavNetworkShare,
  backupRefinedSceneToUav,
  backupRefinedPcd,
  metadatasPullItem,
  syncOneSceneFromUav,
  syncInspectResultsFromUav,
  compareInspectResultsFromUav,
  syncMappingVideoFromUav,
  compareMappingVideoFromUav,
};
