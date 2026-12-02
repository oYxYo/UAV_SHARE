'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const multer = require('multer');
const { logger, baseLogFields } = require('../../core/logger');
const { hasValidPcdStructure, isAllowedPcdMime } = require('../pointcloud/pcdValidate');
const { decodeMultipartFilename } = require('../library/multipartFilename');
const {
  sanitizeSceneKey,
  listScenesByRole,
  summarizeScene,
  resolvePreviewPcdPath,
  resolveMissionPcdPath,
  resolveMappingVideoPath,
  hasMissionSceneData,
  scenePreviewDir,
  scenePreviewPcdPath,
  ensureDir,
  updatePreviewMetaFromUpload,
  deleteSceneByMode,
  listInspectArchives,
  deleteInspectArchive,
  pathExists,
  sceneDir,
} = require('./sceneStorage');
const {
  checkUavNetworkMount,
  previewPullCached,
  syncScenesFromUavNetworkShare,
  previewPushCached,
  pushScenesToUavNetworkShare,
  backupRefinedSceneToUav,
  warmSceneSyncCache,
} = require('./sceneSync');
const { lookupRouteEgress } = require('./routeEgress');
const { removeManifestAssetsForSceneKey } = require('../library/libraryRoutes');
const {
  removeInspectTasksForSceneKey,
  removeInspectTasksByIds,
} = require('../inspection/inspectTaskStore');
const { streamMp4FileWithRange } = require('../video/mp4Stream');
const { createMapRefineRunner, MapRefineError } = require('./mapRefine');

const previewPcdUploadTempDir = path.join(os.tmpdir(), 'uav-scene-pcd-upload');
const mapRefineRunner = createMapRefineRunner({
  backupRefined: backupRefinedSceneToUav,
});

function parseUploadMaxMb(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

function mountSceneRoutes(app, options = {}) {
  const uploadMaxMb = parseUploadMaxMb(
    options.uploadMaxMb ?? process.env.UPLOAD_MAX_MB,
    512,
  );
  const onSceneDeletedAll =
    typeof options.onSceneDeletedAll === 'function' ? options.onSceneDeletedAll : null;
  const onSceneDeleted =
    typeof options.onSceneDeleted === 'function' ? options.onSceneDeleted : null;

  fsp.mkdir(previewPcdUploadTempDir, { recursive: true }).catch(() => {});

  const previewPcdUpload = multer({
    storage: multer.diskStorage({
      destination(_req, _file, cb) {
        cb(null, previewPcdUploadTempDir);
      },
      filename(_req, file, cb) {
        cb(null, `upload-${Date.now()}-${path.basename(file.originalname || 'scene.pcd')}`);
      },
    }),
    limits: { fileSize: uploadMaxMb * 1024 * 1024 },
  });

  app.get('/uav/scenes/sync-status', async (req, res) => {
    const ip = typeof req.query?.ip === 'string' ? req.query.ip.trim() : '';
    if (!ip) {
      return res.status(400).json({ ok: false, error: 'ip is required' });
    }
    const [mount, egress] = await Promise.all([
      checkUavNetworkMount(ip),
      lookupRouteEgress(ip),
    ]);
    return res.json({
      ok: true,
      data: {
        reachable: mount.reachable,
        dataRoot: mount.dataRoot,
        sceneRoot: mount.sceneRoot,
        error: mount.error,
        egress,
      },
    });
  });

  app.post('/uav/scenes/sync-cache/warm', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    if (!ip) {
      return res.status(400).json({ ok: false, error: 'ip is required' });
    }
    const result = await warmSceneSyncCache(ip);
    if (!result.ok) {
      const status =
        result.error === 'network_unreachable' || result.error === 'scene_folder_missing' ? 503 : 500;
      return res.status(status).json({ ok: false, error: result.error, data: result });
    }
    return res.json({ ok: true, data: result });
  });

  app.post('/uav/scenes/sync-preview', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    if (!ip) {
      return res.status(400).json({ ok: false, error: 'ip is required' });
    }

    const result = await previewPullCached(ip);
    if (!result.ok) {
      const status =
        result.error === 'network_unreachable' || result.error === 'scene_folder_missing' ? 503 : 500;
      return res.status(status).json({ ok: false, error: result.error, data: result });
    }

    return res.json({ ok: true, data: result });
  });

  app.post('/uav/scenes/sync', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    const portRaw = body.port == null ? '' : String(body.port).trim();
    const uavId = typeof body.uavId === 'string' ? body.uavId.trim() : null;
    const selectedItems = Array.isArray(body.selectedItems) ? body.selectedItems : undefined;

    if (!ip || !/^\d{1,5}$/.test(portRaw)) {
      return res.status(400).json({ ok: false, error: 'ip and port are required' });
    }
    const portNum = Number(portRaw);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return res.status(400).json({ ok: false, error: 'invalid port' });
    }

    const result = await syncScenesFromUavNetworkShare({
      ip,
      port: String(portNum),
      uavId,
      selectedItems,
    });
    if (!result.ok) {
      const status = result.error === 'network_unreachable' || result.error === 'scene_folder_missing' ? 503 : 500;
      return res.status(status).json({ ok: false, error: result.error, data: result });
    }

    logger.info(
      baseLogFields({
        uavKey: `${ip}:${portNum}`,
        route: 'POST /uav/scenes/sync',
        status: 200,
        added: result.added.length,
        updated: result.updated.length,
        selected: Array.isArray(selectedItems) ? selectedItems.length : null,
      }),
      'UAV scene wired sync completed',
    );

    return res.json({ ok: true, data: result });
  });

  app.get('/uav/scenes/refine-status', (_req, res) => {
    return res.json({ ok: true, data: mapRefineRunner.current() });
  });

  app.post('/uav/scenes/:sceneKey/refine', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
      const job = await mapRefineRunner.start(sceneKey, { ip });
      return res.status(202).json({ ok: true, data: job });
    } catch (error) {
      const code = error instanceof MapRefineError ? error.code : 'refine_failed';
      const status = error instanceof MapRefineError ? error.status : 500;
      logger.warn(
        baseLogFields({
          route: 'POST /uav/scenes/:sceneKey/refine',
          sceneKey,
          error: code,
        }),
        'Map refine rejected',
      );
      return res.status(status).json({ ok: false, error: code });
    }
  });

  app.get('/uav/scenes/:sceneKey/refine', (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    const job = mapRefineRunner.get(sceneKey);
    if (!job) return res.status(404).json({ ok: false, error: 'refine_job_not_found' });
    return res.json({ ok: true, data: job });
  });

  app.post('/uav/scenes/push-preview', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    if (!ip) {
      return res.status(400).json({ ok: false, error: 'ip is required' });
    }

    const result = await previewPushCached(ip);
    if (!result.ok) {
      const status =
        result.error === 'network_unreachable' || result.error === 'scene_folder_missing' ? 503 : 500;
      return res.status(status).json({ ok: false, error: result.error, data: result });
    }

    return res.json({ ok: true, data: result });
  });

  app.post('/uav/scenes/push', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    const sceneKeys = Array.isArray(body.sceneKeys) ? body.sceneKeys : undefined;

    if (!ip) {
      return res.status(400).json({ ok: false, error: 'ip is required' });
    }

    const result = await pushScenesToUavNetworkShare({ ip, sceneKeys });
    if (!result.ok) {
      const status =
        result.error === 'network_unreachable' || result.error === 'scene_folder_missing' ? 503 : 500;
      return res.status(status).json({ ok: false, error: result.error, data: result });
    }

    logger.info(
      baseLogFields({
        uavKey: ip,
        route: 'POST /uav/scenes/push',
        status: 200,
        added: result.added.length,
        updated: result.updated.length,
        selected: Array.isArray(sceneKeys) ? sceneKeys.length : null,
      }),
      'UAV scene wired push completed',
    );

    return res.json({ ok: true, data: result });
  });

  app.get('/uav/scenes', async (req, res) => {
    const roleRaw = typeof req.query?.role === 'string' ? req.query.role.trim().toLowerCase() : 'all';
    const role = ['mission', 'preview', 'route', 'all'].includes(roleRaw) ? roleRaw : 'all';
    const list = await listScenesByRole(role);
    return res.json({ ok: true, data: list });
  });

  // 扫描 scene/*/inspect-result 归档（不依赖 UAV 卡片 / 任务索引）
  app.get('/uav/inspect-archives', async (req, res) => {
    const sceneKeyRaw = typeof req.query?.sceneKey === 'string' ? req.query.sceneKey.trim() : '';
    try {
      const list = await listInspectArchives({
        sceneKey: sceneKeyRaw || undefined,
      });
      return res.json({ ok: true, data: list });
    } catch (e) {
      logger.warn(
        baseLogFields({
          route: 'GET /uav/inspect-archives',
          error: e && e.message ? e.message : 'list_inspect_archives_failed',
        }),
        'Failed to list inspect archives',
      );
      return res.status(500).json({ ok: false, error: 'list_inspect_archives_failed' });
    }
  });

  /** 删除单次巡检归档目录 */
  app.delete('/uav/scenes/:sceneKey/inspect-result/:taskId', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    const taskId = String(req.params?.taskId || '').trim();
    if (!sceneKey) return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    try {
      const result = await deleteInspectArchive(sceneKey, taskId);
      removeInspectTasksByIds([taskId]);
      if (onSceneDeleted) {
        await onSceneDeleted({ sceneKey, mode: 'inspect', taskIds: [taskId] });
      }
      return res.json({ ok: true, data: result });
    } catch (e) {
      const code = e && e.code ? e.code : null;
      if (code === 'invalid_inspect_taskId') {
        return res.status(400).json({ ok: false, error: code });
      }
      if (code === 'inspect_archive_not_found') {
        return res.status(404).json({ ok: false, error: code });
      }
      logger.warn(
        baseLogFields({
          route: 'DELETE /uav/scenes/:sceneKey/inspect-result/:taskId',
          sceneKey,
          taskId,
          error: e && e.message ? e.message : 'delete_inspect_archive_failed',
        }),
        'Failed to delete inspect archive',
      );
      return res.status(500).json({ ok: false, error: 'delete_inspect_archive_failed' });
    }
  });

  app.get('/uav/scenes/:sceneKey', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) {
      return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    }
    const summary = await summarizeScene(sceneKey);
    if (!summary.mission.available && !summary.preview.available && !summary.refined.available) {
      return res.status(404).json({ ok: false, error: 'scene_not_found' });
    }
    return res.json({ ok: true, data: summary });
  });

  /**
   * 删除场景数据。
   * query/body mode:
   * - all：删除整个场景目录（航线、巡检归档、视频等一并删除），并清理该场景的巡检任务索引
   * - preview：删除整个 preview/ 目录，保留根目录 visible.mp4
   * - mission：清空 uav/ 任务点云
   * - refined：删除 refined/ 优化点云
   * - metadatas：删除 metadatas/ 建图原始观测
   * - inspect：仅删除 inspect-result/ 巡检归档，并清理对应任务索引
   */
  app.delete('/uav/scenes/:sceneKey', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) {
      return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const modeRaw =
      (typeof req.query?.mode === 'string' && req.query.mode) ||
      (typeof body.mode === 'string' && body.mode) ||
      '';
    const mode = String(modeRaw).trim().toLowerCase();
    if (!['all', 'preview', 'mission', 'refined', 'metadatas', 'inspect'].includes(mode)) {
      return res.status(400).json({ ok: false, error: 'invalid_delete_mode' });
    }

    if (!(await pathExists(sceneDir(sceneKey)))) {
      return res.status(404).json({ ok: false, error: 'scene_not_found' });
    }

    try {
      const result = await deleteSceneByMode(sceneKey, mode);
      let removedAssets = 0;
      let removedInspectTasks = 0;
      let deletedTaskIds = [];
      if (mode === 'all') {
        const cleaned = await removeManifestAssetsForSceneKey(sceneKey);
        removedAssets = cleaned.removed || 0;
        const taskClean = removeInspectTasksForSceneKey(sceneKey, sanitizeSceneKey);
        removedInspectTasks = taskClean.removed || 0;
        deletedTaskIds = taskClean.taskIds || [];
        if (onSceneDeletedAll) {
          try {
            onSceneDeletedAll({
              sceneKey,
              taskIds: taskClean.taskIds || [],
            });
          } catch (hookErr) {
            logger.warn(
              baseLogFields({
                route: 'DELETE /uav/scenes/:sceneKey',
                sceneKey,
                error: hookErr && hookErr.message ? hookErr.message : 'on_scene_deleted_all_failed',
              }),
              'onSceneDeletedAll hook failed',
            );
          }
        }
      } else if (mode === 'inspect') {
        const ids = Array.isArray(result.removedTaskIds) ? result.removedTaskIds : [];
        deletedTaskIds = ids;
        removedInspectTasks = removeInspectTasksByIds(ids).removed || 0;
      }
      if (onSceneDeleted) {
        await onSceneDeleted({
          sceneKey,
          mode,
          taskIds: deletedTaskIds,
        });
      }
      logger.info(
        baseLogFields({
          route: 'DELETE /uav/scenes/:sceneKey',
          sceneKey,
          mode,
          removedAssets,
          removedInspectTasks,
        }),
        'Scene delete completed',
      );
      return res.json({
        ok: true,
        data: {
          ...result,
          removedAssets,
          removedInspectTasks,
        },
      });
    } catch (e) {
      const code = e && e.code ? e.code : null;
      if (code === 'scene_not_found') {
        return res.status(404).json({ ok: false, error: 'scene_not_found' });
      }
      if (code === 'invalid_delete_mode') {
        return res.status(400).json({ ok: false, error: 'invalid_delete_mode' });
      }
      logger.warn(
        baseLogFields({
          route: 'DELETE /uav/scenes/:sceneKey',
          sceneKey,
          mode,
          error: e && e.message ? e.message : 'delete_scene_failed',
        }),
        'Failed to delete scene',
      );
      return res.status(500).json({ ok: false, error: 'delete_scene_failed' });
    }
  });

  app.get('/uav/scenes/:sceneKey/pcd', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    const roleRaw = typeof req.query?.role === 'string' ? req.query.role.trim().toLowerCase() : 'mission';
    const role = roleRaw === 'preview' ? 'preview' : 'mission';

    if (!sceneKey) {
      return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    }

    let filePath = null;
    if (role === 'preview') {
      filePath = await resolvePreviewPcdPath(sceneKey);
    } else {
      filePath = await resolveMissionPcdPath(sceneKey);
      if (!filePath) {
        return res.status(403).json({ ok: false, error: 'mission_scene_unavailable' });
      }
    }

    if (!filePath) {
      return res.status(404).json({ ok: false, error: 'pcd_not_found' });
    }

    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile() || stat.size <= 0) {
        return res.status(404).json({ ok: false, error: 'pcd_not_found' });
      }
      const summary = await summarizeScene(sceneKey);
      const fileName = summary.displayName || `${sceneKey}.pcd`;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      fs.createReadStream(filePath).pipe(res);
    } catch (e) {
      logger.warn(
        baseLogFields({
          route: 'GET /uav/scenes/:sceneKey/pcd',
          error: e && e.message ? e.message : 'read_pcd_failed',
        }),
        'Failed to read scene pcd',
      );
      return res.status(500).json({ ok: false, error: 'read_pcd_failed' });
    }
  });

  // 建图录制视频：scene/<sceneKey>/visible.mp4 或 infrared.mp4
  app.get('/uav/scenes/:sceneKey/video', async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) {
      return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    }

    const camera = req.query?.camera === 'infrared' ? 'infrared' : 'visible';
    const videoPath = await resolveMappingVideoPath(sceneKey, camera);
    if (!videoPath) {
      return res.status(404).json({ ok: false, error: 'video_not_found' });
    }

    try {
      const streamed = await streamMp4FileWithRange(req, res, videoPath);
      if (!streamed.ok) {
        return res.status(streamed.status).json({ ok: false, error: streamed.error });
      }
    } catch (e) {
      logger.warn(
        baseLogFields({
          route: 'GET /uav/scenes/:sceneKey/video',
          error: e && e.message ? e.message : 'read_mapping_video_failed',
        }),
        'Failed to read mapping scene video',
      );
      return res.status(500).json({ ok: false, error: 'read_mapping_video_failed' });
    }
  });

  app.post('/uav/scenes/:sceneKey/pcd', previewPcdUpload.single('file'), async (req, res) => {
    const sceneKey = sanitizeSceneKey(req.params?.sceneKey || '');
    if (!sceneKey) {
      if (req.file) {
        try {
          await fsp.unlink(req.file.path);
        } catch (_) {
          /* ignore */
        }
      }
      return res.status(400).json({ ok: false, error: 'invalid_scene_key' });
    }
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'no_file' });
    }

    const orig = decodeMultipartFilename(req.file.originalname || '');
    if (!String(orig).toLowerCase().endsWith('.pcd')) {
      try {
        await fsp.unlink(req.file.path);
      } catch (_) {
        /* ignore */
      }
      return res.status(400).json({ ok: false, error: 'expected_pcd' });
    }
    if (!isAllowedPcdMime(req.file.mimetype)) {
      try {
        await fsp.unlink(req.file.path);
      } catch (_) {
        /* ignore */
      }
      return res.status(400).json({ ok: false, error: 'invalid_mime_type' });
    }
    if (!(await hasValidPcdStructure(req.file.path))) {
      try {
        await fsp.unlink(req.file.path);
      } catch (_) {
        /* ignore */
      }
      return res.status(400).json({ ok: false, error: 'invalid_pcd_content' });
    }

    try {
      await ensureDir(scenePreviewDir(sceneKey));
      const destPath = scenePreviewPcdPath(sceneKey);
      await fsp.copyFile(req.file.path, destPath);
      const displayName = orig.toLowerCase().endsWith('.pcd') ? orig : `${orig}.pcd`;
      await updatePreviewMetaFromUpload(sceneKey, { displayName });
      return res.json({
        ok: true,
        data: {
          sceneKey,
          displayName,
          size: req.file.size,
        },
      });
    } catch (e) {
      logger.warn(
        baseLogFields({
          route: 'POST /uav/scenes/:sceneKey/pcd',
          error: e && e.message ? e.message : 'upload_pcd_failed',
        }),
        'Failed to upload preview scene pcd',
      );
      return res.status(500).json({ ok: false, error: 'upload_pcd_failed' });
    } finally {
      try {
        await fsp.unlink(req.file.path);
      } catch (_) {
        /* ignore */
      }
    }
  });
}

module.exports = { mountSceneRoutes, hasMissionSceneData };
