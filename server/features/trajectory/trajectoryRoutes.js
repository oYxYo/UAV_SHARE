'use strict';

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const multer = require('multer');
const os = require('os');
const path = require('path');
const { logger, baseLogFields } = require('../../core/logger');
const { registerRouteInManifest } = require('../library/libraryRoutes');
const { createTrajectoryJobManager, TrajectoryJobError } = require('./trajectoryJobs');

function parseUploadMaxMb(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function sendError(res, error) {
  const code = error instanceof TrajectoryJobError ? error.code : 'trajectory_internal';
  const status = error instanceof TrajectoryJobError ? error.status : 500;
  res.locals.logError = code;
  return res.status(status).json({ ok: false, error: code });
}

function mountTrajectoryRoutes(app, options = {}) {
  const uploadTempDir = path.join(os.tmpdir(), 'uav-trajectory-preview-upload');
  fs.mkdirSync(uploadTempDir, { recursive: true });
  const manager =
    options.manager ||
    createTrajectoryJobManager({
      registerRoute: options.registerRoute || registerRouteInManifest,
    });
  const uploadMaxMb = Math.min(
    parseUploadMaxMb(options.uploadMaxMb ?? process.env.UPLOAD_MAX_MB, 512),
    parseUploadMaxMb(options.routeUploadMaxMb ?? process.env.TRAJECTORY_ROUTE_MAX_MB, 5),
  );
  const upload = multer({
    storage: multer.diskStorage({
      destination(_req, _file, callback) {
        callback(null, uploadTempDir);
      },
      filename(_req, file, callback) {
        const safe = path.basename(String(file.originalname || 'route.route.json')).replace(/[^\w.\-]+/g, '_');
        callback(null, `${crypto.randomUUID()}__${safe}`);
      },
    }),
    limits: { fileSize: uploadMaxMb * 1024 * 1024 },
  });
  const uploadRoute = upload.single('file');
  const receiveRoute = (req, res, next) => {
    uploadRoute(req, res, (error) => {
      if (!error) return next();
      const code = error.code === 'LIMIT_FILE_SIZE' ? 'route_file_too_large' : 'route_upload_failed';
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ ok: false, error: code });
    });
  };

  app.post('/library/trajectory/preview', receiveRoute, async (req, res) => {
    if (!req.file) return res.status(400).json({ ok: false, error: 'no_file' });
    try {
      let routeJson;
      try {
        routeJson = JSON.parse(await fsp.readFile(req.file.path, 'utf8'));
      } catch {
        throw new TrajectoryJobError('invalid_route', 400);
      }
      const data = await manager.preview({
        routeJson,
        originalName: req.file.originalname,
      });
      return res.json({ ok: true, data });
    } catch (error) {
      logger.warn(
        baseLogFields({
          route: 'POST /library/trajectory/preview',
          error: error?.code || error?.message || 'trajectory_internal',
        }),
        'Trajectory preview request failed',
      );
      return sendError(res, error);
    } finally {
      await fsp.rm(req.file.path, { force: true }).catch(() => {});
    }
  });

  app.get('/library/trajectory/jobs/:jobId', async (req, res) => {
    try {
      const data = await manager.getJob(req.params.jobId);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.post('/library/trajectory/jobs/:jobId/commit', async (req, res) => {
    try {
      const data = await manager.commit(req.params.jobId);
      return res.json({ ok: true, data });
    } catch (error) {
      logger.warn(
        baseLogFields({
          route: 'POST /library/trajectory/jobs/:jobId/commit',
          taskId: req.params.jobId || null,
          error: error?.code || error?.message || 'trajectory_commit_failed',
        }),
        'Trajectory commit request failed',
      );
      return sendError(res, error);
    }
  });

  manager.cleanupExpiredJobs().catch((error) => {
    logger.warn(
      baseLogFields({
        route: 'TRAJECTORY_JOB_CLEANUP',
        error: error?.message || 'trajectory_job_cleanup_failed',
      }),
      'Trajectory job cleanup failed',
    );
  });
  return manager;
}

module.exports = {
  mountTrajectoryRoutes,
};
