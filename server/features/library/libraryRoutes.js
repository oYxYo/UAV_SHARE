'use strict';

const multer = require('multer');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { z } = require('zod');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir } = require('../../runtimePaths');
const { SCENE_ROOT_DIR, sceneRouteDir, ensureDir } = require('../scene/sceneStorage');
const { findInFlightInspectTasksForRouteAsset } = require('../inspection/inspectTaskStore');
const { decodeMultipartFilename } = require('./multipartFilename');

const LEGACY_DATA_DIR = path.join(runtimeDir, 'data', 'library');
const dataDir = path.join(runtimeDir, 'data', 'route-assets');
const manifestPath = path.join(dataDir, 'manifest.json');
const uploadTempDir = path.join(os.tmpdir(), 'uav-route-upload');
let manifestWriteQueue = Promise.resolve();

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function migrateLegacyLibraryDir() {
  if (await pathExists(dataDir) || !(await pathExists(LEGACY_DATA_DIR))) return;
  await fsp.mkdir(path.dirname(dataDir), { recursive: true });
  await fsp.rename(LEGACY_DATA_DIR, dataDir);
}

async function ensureLibraryDirs() {
  await migrateLegacyLibraryDir();
  await Promise.all([
    fsp.mkdir(dataDir, { recursive: true }),
    fsp.mkdir(uploadTempDir, { recursive: true }),
    ensureDir(SCENE_ROOT_DIR),
  ]);
}

async function atomicWriteJson(filePath, payloadText) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.tmp-${process.pid}-${Date.now()}`);
  await fsp.writeFile(tmpPath, payloadText, 'utf8');
  await fsp.rename(tmpPath, filePath);
}

async function loadManifest() {
  await ensureLibraryDirs();
  try {
    const raw = await fsp.readFile(manifestPath, 'utf8');
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.assets)) {
      return data;
    }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { assets: [] };
    logger.error(baseLogFields({ route: 'LIBRARY_MANIFEST_LOAD', error: e && e.message ? e.message : 'library_manifest_load_error' }), 'library manifest load error');
  }
  return { assets: [] };
}

function saveManifest(data) {
  const payload = JSON.stringify(data, null, 2);
  manifestWriteQueue = manifestWriteQueue
    .then(async () => {
      await ensureLibraryDirs();
      await atomicWriteJson(manifestPath, payload);
    })
    .catch((e) => {
      logger.error(baseLogFields({ route: 'LIBRARY_MANIFEST_SAVE', error: e && e.message ? e.message : 'library_manifest_save_error' }), 'library manifest save error');
    });
  return manifestWriteQueue;
}

function safeStoredSuffix(originalName) {
  const decoded = decodeMultipartFilename(originalName);
  const ext = path.extname(decoded) || '';
  const base = path.basename(decoded, ext);
  const s = base.replace(/[^\w.\u4e00-\u9fff\-]+/g, '_').slice(0, 120) || 'file';
  return `${s}${ext}`;
}

function routeAbsolutePath(asset) {
  return path.join(SCENE_ROOT_DIR, String(asset.storedName || ''));
}

function assetAbsolutePath(asset) {
  return routeAbsolutePath(asset);
}

function routeAssetFamilyPaths(routePath) {
  const full = path.resolve(routePath);
  const base = path.basename(full);
  if (!base.toLowerCase().endsWith('.route.json')) return [full];
  const stem = base.slice(0, -'.route.json'.length);
  const dir = path.dirname(full);
  return [
    full,
    path.join(dir, `${stem}.trajectory.json`),
    path.join(dir, `${stem}.collision_report.json`),
    path.join(dir, `${stem}.planner.json`),
  ];
}

function publicTrajectoryPayload(raw) {
  return {
    format: raw.format,
    version: raw.version,
    totalDuration: raw.totalDuration ?? null,
    trajectories: Array.isArray(raw.trajectories) ? raw.trajectories : [],
  };
}

function companionTrajectoryPathForAsset(asset) {
  if (!asset || asset.kind !== 'route') return null;
  const routePath = path.resolve(assetAbsolutePath(asset));
  const routeBase = path.basename(routePath);
  if (!routeBase.toLowerCase().endsWith('.route.json')) return null;
  const stem = routeBase.slice(0, -'.route.json'.length);
  return {
    trajectoryName: `${stem}.trajectory.json`,
    trajectoryPath: path.join(path.dirname(routePath), `${stem}.trajectory.json`),
    routeBase,
  };
}

/** First `"totalDuration"` number in a trajectory JSON document (root field in the toolkit schema). */
function extractFirstTotalDuration(text) {
  const match = String(text).match(/"totalDuration"\s*:\s*(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

const TRAJECTORY_DURATION_SCAN_BYTES = 256 * 1024;

async function readFirstTotalDurationForAsset(asset) {
  const companion = companionTrajectoryPathForAsset(asset);
  if (!companion) return null;
  let fh;
  try {
    fh = await fsp.open(companion.trajectoryPath, 'r');
    const { size } = await fh.stat();
    if (!size) return null;
    const length = Math.min(size, TRAJECTORY_DURATION_SCAN_BYTES);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, 0);
    return extractFirstTotalDuration(buf.toString('utf8', 0, bytesRead));
  } catch {
    return null;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore
      }
    }
  }
}

async function respondTrajectoryForAsset(res, asset) {
  const loaded = await loadTrajectoryJsonForAsset(asset);
  if (!loaded.ok) {
    const status = loaded.error === 'trajectory_not_found' ? 404 : 422;
    return res.status(status).json({ ok: false, error: loaded.error });
  }
  return res.json({
    ok: true,
    data: {
      name: loaded.name,
      routeName: loaded.routeName,
      assetId: loaded.id,
      trajectory: publicTrajectoryPayload(loaded.trajectoryJson),
    },
  });
}

function parseUploadMaxMb(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

const uploadKindSchema = z.object({ kind: z.literal('route') });
const listQuerySchema = z.object({
  kind: z.literal('route').optional(),
  sceneKey: z.string().trim().max(120).optional(),
});
const assetIdSchema = z.object({ id: z.string().trim().min(1).max(64).regex(/^[a-f0-9-]+$/i) });
const trajectoryLookupSchema = z.object({
  routeName: z.string().trim().min(1).max(260),
  sceneKey: z.string().trim().max(120).optional(),
});

const routeSceneSchema = z.object({
  sceneKey: z.string().trim().min(1).max(120).optional(),
  sceneName: z.string().trim().min(1).max(200).optional(),
  pcdFileName: z.string().trim().min(1).max(260).optional(),
}).refine((v) => !!(v.sceneKey || v.sceneName), 'scene info required');

const routeWaypointSchema = z.object({
  x: z.union([z.number(), z.string()]),
  y: z.union([z.number(), z.string()]),
  z: z.union([z.number(), z.string()]),
}).passthrough();

const routeJsonSchema = z.object({
  scene: routeSceneSchema,
  waypoints: z.array(routeWaypointSchema).min(1),
}).passthrough();

function normalizeSceneKey(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || null;
}

function parseRouteJsonWithScene(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'invalid_route_json_content' };
  }
  const checked = routeJsonSchema.safeParse(parsed);
  if (!checked.success) return { ok: false, error: 'missing_scene_binding' };
  const scene = checked.data.scene || {};
  const sceneKey = normalizeSceneKey(scene.sceneKey || scene.sceneName);
  if (!sceneKey) return { ok: false, error: 'missing_scene_binding' };
  const withScene = {
    ...checked.data,
    scene: {
      ...scene,
      sceneKey,
    },
  };
  delete withScene.schemaVersion;
  return { ok: true, routeJson: withScene, sceneKey };
}

async function hasValidRouteJsonStructure(filePath) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    const checked = parseRouteJsonWithScene(raw);
    return checked.ok;
  } catch {
    return false;
  }
}

/**
 * 将 scene/<key>/route/ 下的航线文件登记到 manifest（上传、UAV 同步等共用）。
 * 磁盘文件名保持为创建页/机载原名（场景_航线_时间.route.json）；UUID 只写入 manifest.id。
 */
async function registerRouteInManifest({ sceneKey, fileName, filePath, source = null }) {
  const key = normalizeSceneKey(sceneKey);
  if (!key) return { ok: false, error: 'invalid_scene_key' };

  const resolved = path.resolve(filePath);
  let st;
  try {
    st = await fsp.stat(resolved);
    if (!st.isFile() || st.size <= 0) return { ok: false, error: 'empty_file' };
  } catch {
    return { ok: false, error: 'file_missing' };
  }

  const storedFileName = safeStoredSuffix(fileName || path.basename(resolved));
  const routeDir = sceneRouteDir(key);
  const destPath = path.join(routeDir, storedFileName);
  if (path.resolve(resolved) !== path.resolve(destPath)) {
    await ensureDir(routeDir);
    await fsp.copyFile(resolved, destPath);
    try {
      await fsp.unlink(resolved);
    } catch {
      // ignore
    }
  }

  const storedName = path.posix.join(key, 'route', storedFileName);
  const absolutePath = path.join(SCENE_ROOT_DIR, storedName);

  let sceneName = `${key}.pcd`;
  let routeType = 'local';
  try {
    const raw = await fsp.readFile(absolutePath, 'utf8');
    const checked = parseRouteJsonWithScene(raw);
    if (checked.ok) {
      routeType = checked.routeJson.routeType === 'gps' ? 'gps' : 'local';
      sceneName = checked.routeJson.scene.sceneName
        || (routeType === 'gps' ? checked.routeJson.scene.sceneKey || key : sceneName);
    }
  } catch {
    // ignore parse errors; index by path only
  }

  const fileStat = await fsp.stat(absolutePath);
  const data = await loadManifest();
  const existingIdx = data.assets.findIndex((a) => a.kind === 'route' && a.storedName === storedName);
  const id = existingIdx >= 0 ? data.assets[existingIdx].id : crypto.randomUUID();
  const entry = {
    id,
    kind: 'route',
    name: storedFileName,
    storedName,
    size: fileStat.size,
    createdAt: existingIdx >= 0 ? data.assets[existingIdx].createdAt : Date.now(),
    sceneKey: key,
    sceneName,
    routeType,
    source: source || null,
  };

  if (existingIdx >= 0) {
    data.assets[existingIdx] = { ...data.assets[existingIdx], ...entry };
  } else {
    data.assets.push(entry);
  }
  await saveManifest(data);
  return { ok: true, id, storedName, name: storedFileName };
}

async function validateUploadedRoute(file) {
  const routeMimes = new Set(['', 'application/json', 'text/json', 'application/octet-stream', 'text/plain']);
  if (!routeMimes.has(String(file.mimetype || '').toLowerCase())) {
    return { ok: false, error: 'invalid_mime_type' };
  }
  const lower = String(file.originalname || '').toLowerCase();
  if (!lower.endsWith('.json')) return { ok: false, error: 'expected_json' };
  if (!(await hasValidRouteJsonStructure(file.path))) {
    return { ok: false, error: 'invalid_route_json_content' };
  }
  return { ok: true };
}

function gpsRouteDocumentError(routeJson) {
  if (!routeJson || routeJson.routeType !== 'gps') return 'invalid_gps_route';
  if (routeJson.coordinateFrame !== 'WGS84' || routeJson.altitudeReference !== 'ellipsoid') return 'invalid_gps_route';
  if (!routeJson.scene || !(routeJson.scene.sceneKey || routeJson.scene.sceneName)) return 'missing_scene_binding';
  if (!Array.isArray(routeJson.waypoints) || routeJson.waypoints.length < 2) return 'invalid_gps_route';
  for (const waypoint of routeJson.waypoints) {
    const longitude = Number(waypoint && waypoint.x);
    const latitude = Number(waypoint && waypoint.y);
    const height = Number(waypoint && waypoint.z);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || !Number.isFinite(height)) return 'invalid_gps_route';
    const vel = Number(waypoint.vel);
    if (!Number.isFinite(vel) || vel < 0.1 || vel > 6) return 'invalid_gps_route';
    const time = Number(waypoint.time);
    if (!Number.isFinite(time) || time < 0 || time > 3600) return 'invalid_gps_route';
  }
  return null;
}

function mountLibraryRoutes(app, options = {}) {
  ensureLibraryDirs().catch((e) => {
    logger.error(baseLogFields({ route: 'LIBRARY_DIRS_ENSURE', error: e && e.message ? e.message : 'library_ensure_dirs_error' }), 'library ensure dirs error');
  });
  const uploadMaxMb = parseUploadMaxMb(
    options.uploadMaxMb ?? process.env.UPLOAD_MAX_MB,
    512,
  );

  const storage = multer.diskStorage({
    destination(_req, _file, cb) {
      cb(null, uploadTempDir);
    },
    filename(_req, file, cb) {
      // 仅临时目录防撞名；scene/*/route/ 落盘名用原始文件名，不含 UUID
      const id = crypto.randomUUID();
      const suffix = safeStoredSuffix(file.originalname || 'file');
      cb(null, `${id}__${suffix}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: uploadMaxMb * 1024 * 1024 },
  });

  app.get('/library/assets', async (req, res) => {
    const parsedQuery = listQuerySchema.safeParse(req.query || {});
    if (!parsedQuery.success) {
      return res.status(400).json({ ok: false, error: 'invalid_query' });
    }
    const sceneKeyFilter = normalizeSceneKey(parsedQuery.data.sceneKey || '');
    const { assets } = await loadManifest();
    const filtered = assets
      .filter((a) => a.kind === 'route')
      .filter((a) => {
        if (!sceneKeyFilter) return true;
        return normalizeSceneKey(a.sceneKey || '') === sceneKeyFilter;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const list = await Promise.all(
      filtered.map(async (asset) => ({
        id: asset.id,
        kind: asset.kind,
        name: asset.name,
        size: asset.size,
        createdAt: asset.createdAt,
        sceneKey: asset.sceneKey || null,
        sceneName: asset.sceneName || null,
        routeType: asset.routeType === 'gps' ? 'gps' : 'local',
        totalDuration: await readFirstTotalDurationForAsset(asset),
      })),
    );
    res.json({ ok: true, data: list });
  });

  app.get('/library/assets/:id/file', async (req, res) => {
    const parsedId = assetIdSchema.safeParse(req.params || {});
    if (!parsedId.success) {
      return res.status(400).json({ ok: false, error: 'invalid_id' });
    }

    const { assets } = await loadManifest();
    const asset = assets.find((a) => a.id === parsedId.data.id);
    if (!asset || asset.kind !== 'route') {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const full = path.resolve(routeAbsolutePath(asset));
    const baseDir = path.resolve(SCENE_ROOT_DIR);
    const rel = path.relative(baseDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return res.status(400).json({ ok: false, error: 'invalid_path' });
    }
    try {
      await fsp.access(full);
    } catch {
      return res.status(404).json({ ok: false, error: 'file_missing' });
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(asset.name)}`);
    return res.sendFile(full);
  });

  app.get('/library/assets/:id/trajectory', async (req, res) => {
    const parsedId = assetIdSchema.safeParse(req.params || {});
    if (!parsedId.success) {
      return res.status(400).json({ ok: false, error: 'invalid_id' });
    }
    const { assets } = await loadManifest();
    const asset = assets.find((a) => a.id === parsedId.data.id);
    if (!asset || asset.kind !== 'route') {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    return respondTrajectoryForAsset(res, asset);
  });

  app.get('/library/trajectory', async (req, res) => {
    const parsed = trajectoryLookupSchema.safeParse(req.query || {});
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'invalid_query' });
    }
    const asset = await findRouteAssetByName({
      routeName: parsed.data.routeName,
      sceneKey: parsed.data.sceneKey || null,
    });
    if (!asset) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    return respondTrajectoryForAsset(res, asset);
  });

  app.post('/library/upload', upload.single('file'), async (req, res) => {
    const parsedKind = uploadKindSchema.safeParse(req.body || {});
    if (!parsedKind.success) {
      if (req.file) {
        try {
          await fsp.unlink(req.file.path);
        } catch (_) {
          /* ignore */
        }
      }
      return res.status(400).json({ ok: false, error: 'invalid_kind' });
    }
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'no_file' });
    }

    const validation = await validateUploadedRoute(req.file);
    if (!validation.ok) {
      try {
        await fsp.unlink(req.file.path);
      } catch (_) {
        /* ignore */
      }
      return res.status(400).json({ ok: false, error: validation.error });
    }

    let parsedRoute = null;
    try {
      parsedRoute = JSON.parse(await fsp.readFile(req.file.path, 'utf8'));
    } catch {
      parsedRoute = null;
    }
    if (parsedRoute && parsedRoute.routeType === 'gps') {
      const gpsError = gpsRouteDocumentError(parsedRoute);
      if (gpsError) {
        try {
          await fsp.unlink(req.file.path);
        } catch (_) {
          /* ignore */
        }
        return res.status(400).json({ ok: false, error: gpsError });
      }
      const registered = await registerRouteInManifest({
        sceneKey: parsedRoute.scene.sceneKey || parsedRoute.scene.sceneName,
        fileName: req.file.originalname,
        filePath: req.file.path,
        source: 'gps_upload',
      });
      if (!registered.ok) {
        return res.status(400).json({ ok: false, error: registered.error || 'invalid_gps_route' });
      }
      return res.json({ ok: true, data: registered });
    }

    try {
      await fsp.unlink(req.file.path);
    } catch (_) {
      /* ignore */
    }
    return res.status(409).json({
      ok: false,
      error: 'trajectory_preview_required',
    });
  });

  app.delete('/library/assets/:id', async (req, res) => {
    const parsedId = assetIdSchema.safeParse(req.params || {});
    if (!parsedId.success) {
      return res.status(400).json({ ok: false, error: 'invalid_id' });
    }
    const id = parsedId.data.id;
    const data = await loadManifest();
    const idx = data.assets.findIndex((a) => a.id === id);
    if (idx === -1) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const asset = data.assets[idx];
    if (asset.kind === 'route') {
      const blocking = findInFlightInspectTasksForRouteAsset(asset);
      if (blocking.length > 0) {
        return res.status(409).json({
          ok: false,
          error: 'route_in_use',
          data: {
            tasks: blocking.map((t) => ({
              inspectTaskId: t.inspectTaskId,
              status: t.status,
              uavKey: t.uavKey,
            })),
          },
        });
      }
    }
    const full = path.resolve(assetAbsolutePath(asset));
    const baseDir = path.resolve(SCENE_ROOT_DIR);
    const rel = path.relative(baseDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return res.status(400).json({ ok: false, error: 'invalid_path' });
    }
    try {
      await Promise.all(routeAssetFamilyPaths(full).map((filePath) => fsp.rm(filePath, { force: true })));
    } catch (e) {
      logger.error(baseLogFields({ route: 'DELETE /library/assets/:id', error: e && e.message ? e.message : 'library_delete_file_error' }), 'library delete file error');
      return res.status(500).json({ ok: false, error: 'delete_file_failed' });
    }
    data.assets.splice(idx, 1);
    await saveManifest(data);
    return res.json({ ok: true });
  });
}

/**
 * 按航线文件名（及可选 sceneKey）在资源库中查找航线资产，供补发 route_file 使用。
 * @returns {Promise<object|null>}
 */
async function findRouteAssetByName({ routeName, sceneKey = null } = {}) {
  const base = path.basename(String(routeName || '').replace(/\\/g, '/')).trim();
  if (!base) return null;
  const key = sceneKey ? normalizeSceneKey(sceneKey) : null;
  const { assets } = await loadManifest();
  let candidates = (assets || []).filter((a) => a && a.kind === 'route');
  if (key) {
    const scoped = candidates.filter((a) => normalizeSceneKey(a.sceneKey) === key);
    if (scoped.length > 0) candidates = scoped;
  }
  const score = (a) => {
    const name = String(a.name || '');
    const stored = String(a.storedName || '');
    const storedBase = path.basename(stored);
    if (name === base || storedBase === base) return 3;
    if (name.endsWith(base) || storedBase.endsWith(base)) return 2;
    if (stored.includes(base)) return 1;
    return 0;
  };
  let best = null;
  let bestScore = 0;
  for (const a of candidates) {
    const s = score(a);
    if (s <= 0) continue;
    if (
      !best ||
      s > bestScore ||
      (s === bestScore && Number(a.createdAt || 0) > Number(best.createdAt || 0))
    ) {
      best = a;
      bestScore = s;
    }
  }
  return best;
}

async function loadRouteJsonForAsset(asset) {
  if (!asset || asset.kind !== 'route') return { ok: false, error: 'not_found' };
  const full = path.resolve(assetAbsolutePath(asset));
  try {
    const raw = await fsp.readFile(full, 'utf8');
    const checked = parseRouteJsonWithScene(raw);
    if (!checked.ok) return { ok: false, error: checked.error || 'invalid_route_json_content' };
    return {
      ok: true,
      routeJson: checked.routeJson,
      sceneKey: checked.sceneKey,
      name: asset.name || path.basename(full),
      id: asset.id,
    };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, error: 'not_found' };
    return { ok: false, error: 'read_failed' };
  }
}

async function loadTrajectoryJsonForAsset(asset) {
  const companion = companionTrajectoryPathForAsset(asset);
  if (!companion) {
    if (!asset || asset.kind !== 'route') return { ok: false, error: 'not_found' };
    return { ok: false, error: 'trajectory_not_found' };
  }
  const { trajectoryName, trajectoryPath, routeBase } = companion;
  try {
    const parsed = JSON.parse(await fsp.readFile(trajectoryPath, 'utf8'));
    if (
      !parsed ||
      parsed.format !== 'tkfly_trajectory_coefficients_json' ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.trajectories)
    ) {
      return { ok: false, error: 'invalid_trajectory' };
    }
    return {
      ok: true,
      trajectoryJson: parsed,
      name: trajectoryName,
      routeName: asset.name || routeBase,
      id: asset.id,
    };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, error: 'trajectory_not_found' };
    return { ok: false, error: 'invalid_trajectory' };
  }
}

/** 从资源库 manifest 移除绑定到某场景的航线等条目（文件由调用方负责删除） */
async function removeManifestAssetsForSceneKey(sceneKey) {
  const key = normalizeSceneKey(sceneKey);
  if (!key) return { removed: 0 };
  const data = await loadManifest();
  const before = Array.isArray(data.assets) ? data.assets.length : 0;
  data.assets = (data.assets || []).filter((a) => {
    const assetKey = normalizeSceneKey(a.sceneKey || a.sceneName || '');
    if (assetKey && assetKey === key) return false;
    const stored = String(a.storedName || '').replace(/\\/g, '/');
    if (stored === key || stored.startsWith(`${key}/`)) return false;
    return true;
  });
  const removed = before - data.assets.length;
  if (removed > 0) await saveManifest(data);
  return { removed };
}

module.exports = {
  mountLibraryRoutes,
  registerRouteInManifest,
  loadManifest,
  findRouteAssetByName,
  loadRouteJsonForAsset,
  loadTrajectoryJsonForAsset,
  extractFirstTotalDuration,
  readFirstTotalDurationForAsset,
  removeManifestAssetsForSceneKey,
  routeAssetFamilyPaths,
};
