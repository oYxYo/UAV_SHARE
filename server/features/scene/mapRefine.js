'use strict';

const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir, repoDir } = require('../../runtimePaths');
const {
  sanitizeSceneKey,
  sceneDir,
  sceneMetadatasDir,
  sceneRefinedDir,
  ensureDir,
  hasSceneMetadatas,
  fileHasContent,
  pathExists,
} = require('./sceneStorage');

const execFileAsync = promisify(execFile);

class MapRefineError extends Error {
  constructor(code, status = 500, detail = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function parsePositiveNumber(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function defaultExecutable() {
  const packagedRoot = path.join(runtimeDir, 'tools', 'map_refine', 'windows');
  const developmentRoot = path.join(repoDir, 'tools', 'map_refine', 'windows');
  const root = process.pkg ? packagedRoot : developmentRoot;
  return process.env.MAP_REFINE_PATH
    ? path.resolve(runtimeDir, process.env.MAP_REFINE_PATH)
    : path.join(root, 'map_refine.exe');
}

function toToolPath(filePath) {
  return path.resolve(filePath).replace(/\\/g, '/');
}

function parseToolStdout(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

function failureFromTool(error) {
  const parsed = parseToolStdout(error && error.stdout);
  if (parsed && parsed.ok === false && parsed.errorCode) {
    const status = parsed.errorCode === 'invalid_input' ? 422 : 500;
    return new MapRefineError(String(parsed.errorCode), status, parsed.message || null);
  }
  const message = String((error && error.message) || '');
  if (error && (error.killed || error.code === 'ETIMEDOUT' || /timed out/i.test(message))) {
    return new MapRefineError('refine_timeout', 500);
  }
  if (error && error.code === 'ENOENT') {
    return new MapRefineError('refine_tool_missing', 500);
  }
  return new MapRefineError('refine_failed', 500, (error && (error.stderr || error.message)) || null);
}

function publicBackup(backup) {
  if (!backup || typeof backup !== 'object') return null;
  return {
    reachable: Boolean(backup.reachable),
    action: backup.action || null,
    error: backup.error || null,
  };
}

function publicJob(job) {
  return {
    jobId: job.jobId,
    sceneKey: job.sceneKey,
    status: job.status,
    error: job.error || null,
    message: job.message || null,
    phase: job.phase || null,
    backup: publicBackup(job.backup),
  };
}

function createMapRefineRunner(options = {}) {
  const jobsRoot = options.jobsRoot || path.join(runtimeDir, 'data', 'map-refine-jobs');
  const executable = options.executable || defaultExecutable();
  const timeoutMs = parsePositiveNumber(
    options.timeoutMs ?? process.env.MAP_REFINE_TIMEOUT_MS,
    30 * 60 * 1000,
  );
  const runTool =
    options.runTool ||
    (async (toolPath, requestFile) =>
      execFileAsync(toolPath, ['--request', requestFile], {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      }));
  const checkTool = !options.runTool;

  /** @type {Map<string, object>} */
  const jobsByScene = new Map();
  let active = null;

  async function resolveRefineInput(sceneKey) {
    const key = sanitizeSceneKey(sceneKey);
    if (!(await hasSceneMetadatas(key))) {
      throw new MapRefineError('refine_input_missing', 422);
    }
    // 程序读的是场景目录里的 metadatas/，输出文件名取该目录名。
    return sceneDir(key);
  }

  async function publishOutput(sceneKey, outputDir) {
    const key = sanitizeSceneKey(sceneKey);
    const produced = path.join(outputDir, `${key}.pcd`);
    if (!(await fileHasContent(produced))) {
      throw new MapRefineError('output_failed', 500, 'refined pcd missing');
    }
    const staging = path.join(sceneDir(key), `.refined-staging-${process.pid}`);
    await fsp.rm(staging, { recursive: true, force: true });
    await ensureDir(staging);
    await fsp.copyFile(produced, path.join(staging, `${key}.pcd`));
    const producedJson = `${produced}.sha256.json`;
    if (await pathExists(producedJson)) {
      await fsp.copyFile(producedJson, path.join(staging, `${key}.pcd.sha256.json`));
    }
    const vynorSrc = path.join(outputDir, 'vynor');
    if (await pathExists(vynorSrc)) {
      await fsp.cp(vynorSrc, path.join(staging, 'vynor'), { recursive: true });
    }
    const refinedDir = sceneRefinedDir(key);
    await fsp.rm(refinedDir, { recursive: true, force: true });
    try {
      await fsp.rename(staging, refinedDir);
    } catch {
      await fsp.rm(refinedDir, { recursive: true, force: true });
      await fsp.rename(staging, refinedDir);
    }
  }

  async function execute(job) {
    const jobDir = path.join(jobsRoot, job.jobId);
    await fsp.rm(jobDir, { recursive: true, force: true });
    await ensureDir(jobDir);
    const outputDir = path.join(jobDir, 'output');
    const requestFile = path.join(jobDir, 'request.json');
    const request = {
      inputSceneDirectory: toToolPath(job.sourceDir),
      outputSceneDirectory: toToolPath(outputDir),
    };
    await fsp.writeFile(requestFile, `${JSON.stringify(request, null, 2)}\n`, 'utf8');
    let stdout = '';
    try {
      const result = await runTool(executable, requestFile);
      stdout = result && result.stdout ? result.stdout : '';
    } catch (error) {
      throw failureFromTool(error);
    }
    const parsed = parseToolStdout(stdout);
    if (!parsed || parsed.ok !== true) {
      throw new MapRefineError(
        parsed && parsed.errorCode ? String(parsed.errorCode) : 'refine_failed',
        500,
        parsed && parsed.message ? parsed.message : null,
      );
    }
    await publishOutput(job.sceneKey, outputDir);
  }

  async function backupAfterSuccess(job) {
    if (typeof options.backupRefined !== 'function') {
      job.backup = null;
      return;
    }
    job.phase = 'backup';
    try {
      job.backup = publicBackup(
        await options.backupRefined({
          sceneKey: job.sceneKey,
          ip: job.uavIp || null,
        }),
      ) || { reachable: false, action: null, error: 'backup_failed' };
    } catch (error) {
      job.backup = { reachable: false, action: null, error: 'backup_failed' };
      logger.warn(
        baseLogFields({
          route: 'POST /uav/scenes/:sceneKey/refine',
          sceneKey: job.sceneKey,
          error: error && error.message ? error.message : 'backup_failed',
        }),
        'Map refine backup failed',
      );
    } finally {
      job.phase = null;
    }
    logger.info(
      baseLogFields({
        route: 'POST /uav/scenes/:sceneKey/refine',
        sceneKey: job.sceneKey,
        reachable: Boolean(job.backup && job.backup.reachable),
        action: job.backup ? job.backup.action : null,
        error: job.backup ? job.backup.error : null,
      }),
      'Map refine backup finished',
    );
  }

  async function start(sceneKey, request = {}) {
    const key = sanitizeSceneKey(sceneKey);
    if (!key) throw new MapRefineError('invalid_scene_key', 400);
    if (active) {
      if (active.sceneKey === key) return publicJob(active);
      throw new MapRefineError('refine_busy', 409);
    }
    if (checkTool) {
      try {
        await fsp.access(executable);
      } catch {
        throw new MapRefineError('refine_tool_missing', 500);
      }
    }
    const sourceDir = await resolveRefineInput(key);
    const requestedIp = request && typeof request.ip === 'string' ? request.ip.trim() : '';
    const job = {
      jobId: `MAP_REFINE_${crypto.randomBytes(8).toString('hex')}`,
      sceneKey: key,
      sourceDir,
      uavIp: requestedIp || null,
      status: 'running',
      phase: null,
      error: null,
      message: null,
      backup: null,
    };
    jobsByScene.set(key, job);
    active = job;
    job.done = execute(job)
      .then(async () => {
        await backupAfterSuccess(job);
        job.status = 'succeeded';
      })
      .catch((error) => {
        job.status = 'failed';
        job.error = error instanceof MapRefineError ? error.code : 'refine_failed';
        job.message = error && error.detail ? String(error.detail) : null;
        logger.warn(
          baseLogFields({
            route: 'POST /uav/scenes/:sceneKey/refine',
            sceneKey: key,
            error: job.error,
          }),
          'Map refine failed',
        );
      })
      .finally(async () => {
        if (active === job) active = null;
        await fsp.rm(path.join(jobsRoot, job.jobId), { recursive: true, force: true }).catch(() => {});
      });
    return publicJob(job);
  }

  function get(sceneKey) {
    const key = sanitizeSceneKey(sceneKey);
    const job = jobsByScene.get(key);
    return job ? publicJob(job) : null;
  }

  function current() {
    return active ? publicJob(active) : null;
  }

  function wait(sceneKey) {
    const key = sanitizeSceneKey(sceneKey);
    const job = jobsByScene.get(key);
    return job && job.done ? job.done : Promise.resolve();
  }

  return { start, get, current, wait };
}

module.exports = {
  MapRefineError,
  createMapRefineRunner,
  defaultExecutable,
};
