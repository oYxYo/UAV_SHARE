'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { logger, baseLogFields } = require('../../core/logger');
const { streamMp4FileWithRange } = require('../video/mp4Stream');

function isWindowsPlatform() {
  return process.platform === 'win32';
}

function compareEntryName(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'zh-Hans-CN', {
    sensitivity: 'base',
  });
}

async function listWindowsDriveRoots() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const drivePath = `${letter}:\\`;
      try {
        await fsp.access(drivePath, fs.constants.R_OK);
        return {
          name: `${letter}:`,
          fullPath: drivePath,
          isDirectory: true,
          isRoot: true,
        };
      } catch {
        return null;
      }
    }),
  );
  return checks.filter(Boolean).sort((a, b) => compareEntryName(a.name, b.name));
}

function normalizeAbsolutePath(rawPath) {
  const input = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!input) return null;
  const resolved = path.resolve(input);
  return path.isAbsolute(resolved) ? resolved : null;
}

function hasExtension(filePath, extension) {
  return path.extname(String(filePath || '')).toLowerCase() === extension;
}

function mountLocalStorageRoutes(app) {
  app.get('/local/storage/list', async (req, res) => {
    const requestedDir = normalizeAbsolutePath(req.query?.dir);
    let currentPath = requestedDir;
    try {
      if (!currentPath) {
        if (isWindowsPlatform()) {
          const roots = await listWindowsDriveRoots();
          return res.json({
            ok: true,
            data: {
              currentPath: null,
              parentPath: null,
              entries: roots,
            },
          });
        }
        currentPath = path.parse(process.cwd()).root || '/';
      }

      if (!path.isAbsolute(currentPath)) {
        return res.status(400).json({ ok: false, error: 'dir must be an absolute path' });
      }

      const currentStat = await fsp.stat(currentPath);
      if (!currentStat.isDirectory()) {
        return res.status(400).json({ ok: false, error: 'dir is not a directory' });
      }

      const dirents = await fsp.readdir(currentPath, { withFileTypes: true });
      const entries = dirents
        .map((item) => ({
          name: item.name,
          fullPath: path.join(currentPath, item.name),
          isDirectory: item.isDirectory(),
          isRoot: false,
        }))
        .sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
          return compareEntryName(a.name, b.name);
        });

      const parent = path.dirname(currentPath);
      const hasParent = parent && parent !== currentPath;
      return res.json({
        ok: true,
        data: {
          currentPath,
          parentPath: hasParent ? parent : null,
          entries,
        },
      });
    } catch (error) {
      const message =
        error && error.code === 'ENOENT' ? 'directory not found' : 'list_local_storage_failed';
      logger.warn(
        baseLogFields({
          route: 'GET /local/storage/list',
          dir: currentPath || null,
          error: error && error.message ? error.message : message,
        }),
        'Failed to list local storage',
      );
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.get('/local/storage/pcd', async (req, res) => {
    const filePath = normalizeAbsolutePath(req.query?.path);
    if (!filePath) {
      return res.status(400).json({ ok: false, error: 'path must be an absolute path' });
    }
    if (!hasExtension(filePath, '.pcd')) {
      return res.status(400).json({ ok: false, error: 'only .pcd files are supported' });
    }

    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        return res.status(400).json({ ok: false, error: 'path is not a file' });
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      const message = error && error.code === 'ENOENT' ? 'pcd_not_found' : 'read_local_pcd_failed';
      logger.warn(
        baseLogFields({
          route: 'GET /local/storage/pcd',
          error: error && error.message ? error.message : message,
        }),
        'Failed to read local pcd',
      );
      return res.status(404).json({ ok: false, error: message });
    }
  });

  app.get('/local/storage/video', async (req, res) => {
    const filePath = normalizeAbsolutePath(req.query?.path);
    if (!filePath) {
      return res.status(400).json({ ok: false, error: 'path must be an absolute path' });
    }
    if (!hasExtension(filePath, '.mp4')) {
      return res.status(400).json({ ok: false, error: 'only .mp4 files are supported' });
    }

    try {
      const streamed = await streamMp4FileWithRange(req, res, filePath);
      if (!streamed.ok) {
        return res.status(streamed.status).json({ ok: false, error: streamed.error });
      }
    } catch (error) {
      const message =
        error && error.code === 'ENOENT' ? 'video_not_found' : 'read_local_video_failed';
      logger.warn(
        baseLogFields({
          route: 'GET /local/storage/video',
          error: error && error.message ? error.message : message,
        }),
        'Failed to read local video',
      );
      return res.status(404).json({ ok: false, error: message });
    }
  });

  app.get('/local/storage/image', async (req, res) => {
    const filePath = normalizeAbsolutePath(req.query?.path);
    if (!filePath) {
      return res.status(400).json({ ok: false, error: 'path must be an absolute path' });
    }
    if (!hasExtension(filePath, '.png')) {
      return res.status(400).json({ ok: false, error: 'only .png files are supported' });
    }

    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        return res.status(400).json({ ok: false, error: 'path is not a file' });
      }
      res.setHeader('Content-Type', 'image/png');
      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      const message =
        error && error.code === 'ENOENT' ? 'image_not_found' : 'read_local_image_failed';
      logger.warn(
        baseLogFields({
          route: 'GET /local/storage/image',
          error: error && error.message ? error.message : message,
        }),
        'Failed to read local image',
      );
      return res.status(404).json({ ok: false, error: message });
    }
  });
}

module.exports = {
  mountLocalStorageRoutes,
};
