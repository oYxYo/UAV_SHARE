'use strict';

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir, repoDir } = require('../../runtimePaths');
const {
  ensureDir,
  resolveMissionPcdPath,
  sanitizeSceneKey,
  sceneRouteDir,
  sha256File,
} = require('../scene/sceneStorage');
const { computePcdBounds } = require('./pcdBounds');
const { decodeMultipartFilename } = require('../library/multipartFilename');

const execFileAsync = promisify(execFile);
const TRAJECTORY_FORMAT = 'tkfly_trajectory_coefficients_json';
const COLLISION_REPORT_FORMAT = 'tkfly_trajectory_collision_report';

class TrajectoryJobError extends Error {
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

function defaultToolPaths() {
  const packagedRoot = path.join(runtimeDir, 'tools', 'uav-trajectory');
  const developmentRoot = path.join(repoDir, 'tools', 'uav_trajectory_toolkit', 'windows');
  const root = process.pkg ? packagedRoot : developmentRoot;
  const executable = process.env.UAV_TRAJECTORY_PATH
    ? path.resolve(runtimeDir, process.env.UAV_TRAJECTORY_PATH)
    : path.join(root, 'uav-trajectory.exe');
  return {
    executable,
    plannerConfig: process.env.UAV_TRAJECTORY_CONFIG
      ? path.resolve(runtimeDir, process.env.UAV_TRAJECTORY_CONFIG)
      : path.join(root, 'planner.json'),
    packageJson: process.env.UAV_TRAJECTORY_PACKAGE
      ? path.resolve(runtimeDir, process.env.UAV_TRAJECTORY_PACKAGE)
      : path.join(process.env.UAV_TRAJECTORY_PATH ? path.dirname(executable) : root, 'package.json'),
  };
}

function safeRouteFileName(originalName) {
  const base = path.basename(String(decodeMultipartFilename(originalName) || '').replace(/\\/g, '/'));
  if (!base.toLowerCase().endsWith('.route.json')) {
    throw new TrajectoryJobError('expected_route_json', 400);
  }
  const safe = base.replace(/[^\w.\u4e00-\u9fff\-]+/g, '_').slice(0, 220);
  if (!safe || safe === '.route.json') throw new TrajectoryJobError('invalid_route_name', 400);
  return safe;
}

function routeStem(fileName) {
  return fileName.replace(/\.route\.json$/i, '');
}

function validateRoute(routeJson) {
  if (!routeJson || typeof routeJson !== 'object' || Array.isArray(routeJson)) {
    throw new TrajectoryJobError('invalid_route', 400);
  }
  if (routeJson.routeType === 'gps') throw new TrajectoryJobError('gps_route_no_trajectory', 400);
  const scene = routeJson.scene;
  if (!scene || typeof scene !== 'object') throw new TrajectoryJobError('missing_scene_binding', 400);
  const sceneKey = String(scene.sceneKey || scene.sceneName || '').trim();
  if (!sceneKey) throw new TrajectoryJobError('missing_scene_binding', 400);
  if (!Array.isArray(routeJson.waypoints) || routeJson.waypoints.length < 2) {
    throw new TrajectoryJobError('invalid_route', 400);
  }
  for (const waypoint of routeJson.waypoints) {
    if (!waypoint || !['x', 'y', 'z'].every((key) => Number.isFinite(Number(waypoint[key])))) {
      throw new TrajectoryJobError('invalid_route', 400);
    }
    if (waypoint.yaw != null) {
      const yaw = Number(waypoint.yaw);
      if (!Number.isFinite(yaw) || yaw < -180 || yaw > 180) {
        throw new TrajectoryJobError('invalid_route_yaw', 400);
      }
    }
  }
  return sanitizeSceneKey(sceneKey);
}

async function readJson(filePath, errorCode) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new TrajectoryJobError(errorCode, 500, error?.message || null);
  }
}

async function atomicWriteJson(filePath, value) {
  await ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, filePath);
}

function mapProcessError(error) {
  const text = String(error || '');
  if (/cannot open PCD|PCD must|unsupported PCD/i.test(text)) return ['pcd_unsupported', 422];
  if (/voxel map dimensions|too large/i.test(text)) return ['map_too_large', 422];
  if (/safe corridor generation failed/i.test(text)) return ['corridor_failed', 422];
  if (/collision scan exceeds/i.test(text)) return ['collision_scan_limit', 422];
  if (/optimization failed/i.test(text)) return ['optimization_failed', 422];
  if (/route needs|waypoints|yaw must|route JSON/i.test(text)) return ['invalid_route', 400];
  return ['trajectory_internal', 500];
}

async function publicJobData(job) {
  let trajectory = null;
  if (job.paths?.trajectory) {
    try {
      const raw = await readJson(job.paths.trajectory, 'trajectory_output_invalid');
      // Strip planner/source blobs; UI only needs coefficients for resampling.
      trajectory = {
        format: raw.format,
        version: raw.version,
        totalDuration: raw.totalDuration ?? null,
        trajectories: Array.isArray(raw.trajectories) ? raw.trajectories : [],
      };
    } catch {
      trajectory = null;
    }
  }
  return {
    jobId: job.jobId,
    status: job.status,
    process: job.process || null,
    collisionFree: job.collisionFree === true,
    trajectoryAccepted: job.committed === true,
    stem: job.stem,
    sceneKey: job.sceneKey,
    mapBound: job.mapBound || null,
    summary: job.summary || null,
    collisionIntervals: Array.isArray(job.collisionIntervals) ? job.collisionIntervals : [],
    trajectory,
    createdAt: job.createdAt,
    committedAt: job.committedAt || null,
    assetId: job.assetId || null,
    routeName: job.routeName,
  };
}

function sameFileSnapshot(left, right) {
  return (
    left &&
    right &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

function createTrajectoryJobManager(options = {}) {
  const jobsRoot = options.jobsRoot || path.join(runtimeDir, 'data', 'trajectory-jobs');
  const toolPaths = { ...defaultToolPaths(), ...(options.toolPaths || {}) };
  const timeoutMs = parsePositiveNumber(options.timeoutMs ?? process.env.TRAJECTORY_TIMEOUT_MS, 120_000);
  const configuredMaxVoxels = Number(options.maxVoxels ?? process.env.TRAJECTORY_MAX_VOXELS);
  const maxVoxels =
    Number.isFinite(configuredMaxVoxels) && configuredMaxVoxels > 0
      ? configuredMaxVoxels
      : null;
  const ttlMs = parsePositiveNumber(options.ttlMs ?? process.env.TRAJECTORY_JOB_TTL_MS, 60 * 60 * 1000);
  const resolvePcd = options.resolveMissionPcdPath || resolveMissionPcdPath;
  const resolveRouteDir = options.sceneRouteDir || sceneRouteDir;
  const registerRoute = options.registerRoute;
  const runTool =
    options.runTool ||
    (async (executable, requestFile) =>
      execFileAsync(executable, ['--request', requestFile], {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      }));
  let queue = Promise.resolve();

  function enqueue(work) {
    const pending = queue.then(work);
    queue = pending.catch(() => {});
    return pending;
  }

  function jobDir(jobId) {
    if (!/^TRAJECTORY_JOB_[A-F0-9]{32}$/i.test(String(jobId || ''))) {
      throw new TrajectoryJobError('invalid_trajectory_job', 400);
    }
    return path.join(jobsRoot, jobId);
  }

  async function writeJob(job) {
    await atomicWriteJson(path.join(jobDir(job.jobId), 'status.json'), job);
    return job;
  }

  async function getJob(jobId) {
    try {
      return await readJson(path.join(jobDir(jobId), 'status.json'), 'trajectory_job_not_found');
    } catch (error) {
      if (error instanceof TrajectoryJobError && error.code === 'invalid_trajectory_job') throw error;
      throw new TrajectoryJobError('trajectory_job_not_found', 404);
    }
  }

  async function cleanupExpiredJobs() {
    await ensureDir(jobsRoot);
    let names = [];
    try {
      names = await fsp.readdir(jobsRoot);
    } catch {
      return;
    }
    const cutoff = Date.now() - ttlMs;
    await Promise.all(
      names
        .filter((name) => /^TRAJECTORY_JOB_[A-F0-9]{32}$/i.test(name))
        .map(async (name) => {
          const dir = path.join(jobsRoot, name);
          try {
            const stat = await fsp.stat(dir);
            if (stat.mtimeMs < cutoff) await fsp.rm(dir, { recursive: true, force: true });
          } catch {
            // Best-effort cleanup must not block new previews.
          }
        }),
    );
  }

  async function preview({ routeJson, originalName }) {
    return enqueue(async () => {
      await cleanupExpiredJobs();
      const startedAt = Date.now();
      const routeName = safeRouteFileName(originalName);
      const stem = routeStem(routeName);
      const sceneKey = validateRoute(routeJson);
      const normalizedRoute = {
        ...routeJson,
        scene: { ...routeJson.scene, sceneKey },
      };
      delete normalizedRoute.schemaVersion;
      const pcdPath = await resolvePcd(sceneKey);
      if (!pcdPath) throw new TrajectoryJobError('mission_scene_unavailable', 403);

      for (const requiredPath of [toolPaths.executable, toolPaths.plannerConfig, toolPaths.packageJson]) {
        try {
          await fsp.access(requiredPath, fs.constants.R_OK);
        } catch {
          throw new TrajectoryJobError('trajectory_exe_missing', 503);
        }
      }

      const jobId = `TRAJECTORY_JOB_${crypto.randomUUID().replace(/-/g, '').toUpperCase()}`;
      const dir = jobDir(jobId);
      const inputDir = path.join(dir, 'input');
      const outputDir = path.join(dir, 'output');
      await Promise.all([ensureDir(inputDir), ensureDir(outputDir)]);

      const routePath = path.join(inputDir, routeName);
      const plannerName = `${stem}.planner.json`;
      const plannerPath = path.join(inputDir, plannerName);
      const trajectoryName = `${stem}.trajectory.json`;
      const collisionReportName = `${stem}.collision_report.json`;
      const trajectoryPath = path.join(outputDir, trajectoryName);
      const collisionReportPath = path.join(outputDir, collisionReportName);
      const requestPath = path.join(dir, 'request.json');
      const processLogPath = path.join(dir, 'process.log');

      const planner = await readJson(toolPaths.plannerConfig, 'trajectory_config_invalid');
      const config = planner.uav_pla_con && typeof planner.uav_pla_con === 'object' ? planner.uav_pla_con : planner;
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new TrajectoryJobError('trajectory_config_invalid', 500);
      }
      const pcdStatBefore = await fsp.stat(pcdPath);
      const bounds = await computePcdBounds(pcdPath);
      const pcdSha256 = await sha256File(pcdPath);
      const pcdStatAtExecution = await fsp.stat(pcdPath);
      if (!sameFileSnapshot(pcdStatBefore, pcdStatAtExecution)) {
        throw new TrajectoryJobError('mission_scene_changed', 409);
      }
      const mapBound = [
        bounds.min[0],
        bounds.max[0],
        bounds.min[1],
        bounds.max[1],
        bounds.min[2],
        bounds.max[2],
      ];
      const voxelWidth = Number(config.VoxelWidth);
      if (!Number.isFinite(voxelWidth) || voxelWidth <= 0) {
        throw new TrajectoryJobError('trajectory_config_invalid', 500);
      }
      const voxelEstimate =
        Math.ceil((mapBound[1] - mapBound[0]) / voxelWidth) *
        Math.ceil((mapBound[3] - mapBound[2]) / voxelWidth) *
        Math.ceil((mapBound[5] - mapBound[4]) / voxelWidth);
      if (!Number.isFinite(voxelEstimate) || (maxVoxels != null && voxelEstimate > maxVoxels)) {
        throw new TrajectoryJobError('map_too_large', 422);
      }
      config.MapBound = mapBound;

      await Promise.all([
        atomicWriteJson(routePath, normalizedRoute),
        atomicWriteJson(plannerPath, planner),
      ]);
      await atomicWriteJson(requestPath, {
        routeFile: routePath,
        pointcloudFile: pcdPath,
        plannerConfigFile: plannerPath,
        trajectoryOutput: trajectoryPath,
        collisionReportOutput: collisionReportPath,
        collisionSamplePeriodSec: parsePositiveNumber(process.env.TRAJECTORY_COLLISION_SAMPLE_PERIOD_SEC, 0.02),
        maxCollisionSamples: Math.trunc(
          parsePositiveNumber(process.env.TRAJECTORY_MAX_COLLISION_SAMPLES, 1_000_000),
        ),
        includeCollisionSamples: false,
      });

      let stdout = '';
      let stderr = '';
      let exitCode = 0;
      try {
        const result = await runTool(toolPaths.executable, requestPath);
        stdout = String(result?.stdout || '');
        stderr = String(result?.stderr || '');
      } catch (error) {
        stdout = String(error?.stdout || '');
        stderr = String(error?.stderr || error?.message || '');
        exitCode = Number.isInteger(error?.code) ? error.code : null;
        await fsp.writeFile(processLogPath, stderr, 'utf8');
        const timedOut = error?.killed === true || error?.code === 'ETIMEDOUT' || error?.signal;
        const [code, status] = timedOut ? ['trajectory_timeout', 504] : mapProcessError(`${stdout}\n${stderr}`);
        logger.error(
          baseLogFields({
            route: 'TRAJECTORY_CLI',
            taskId: jobId,
            sceneKey,
            exitCode,
            durationMs: Date.now() - startedAt,
            error: code,
            stderrTail: stderr.slice(-16 * 1024),
          }),
          'Trajectory optimizer failed',
        );
        throw new TrajectoryJobError(code, status);
      }
      await fsp.writeFile(processLogPath, stderr, 'utf8');

      let statusPayload = null;
      const stdoutText = stdout.trim();
      if (stdoutText) {
        try {
          const parsedStatus = JSON.parse(stdoutText);
          if (
            parsedStatus &&
            typeof parsedStatus === 'object' &&
            !Array.isArray(parsedStatus) &&
            typeof parsedStatus.ok === 'boolean'
          ) {
            statusPayload = parsedStatus;
          }
        } catch {
          // Some released tool builds create both valid output files but omit the documented
          // stdout status JSON. Validate those files below before deciding whether the job failed.
        }
      }
      if (!statusPayload) {
        logger.warn(
          baseLogFields({
            route: 'TRAJECTORY_CLI',
            taskId: jobId,
            sceneKey,
            exitCode,
            durationMs: Date.now() - startedAt,
            error: 'trajectory_cli_status_missing',
            stderrTail: stderr.slice(-16 * 1024),
          }),
          'Trajectory optimizer omitted valid status JSON; falling back to output validation',
        );
      }
      if (statusPayload && (exitCode !== 0 || statusPayload.ok !== true)) {
        const [code, status] = mapProcessError(statusPayload?.error || stderr);
        logger.error(
          baseLogFields({
            route: 'TRAJECTORY_CLI',
            taskId: jobId,
            sceneKey,
            exitCode,
            durationMs: Date.now() - startedAt,
            error: code,
            stderrTail: stderr.slice(-16 * 1024),
          }),
          'Trajectory optimizer reported failure',
        );
        throw new TrajectoryJobError(code, status);
      }

      const pcdStatAfter = await fsp.stat(pcdPath);
      if (!sameFileSnapshot(pcdStatAtExecution, pcdStatAfter)) {
        throw new TrajectoryJobError('mission_scene_changed', 409);
      }
      const [trajectory, collisionReport, plannerSha256, toolkitPackageSha256] =
        await Promise.all([
          readJson(trajectoryPath, 'trajectory_output_invalid'),
          readJson(collisionReportPath, 'collision_report_invalid'),
          sha256File(plannerPath),
          sha256File(toolPaths.packageJson),
        ]);
      if (trajectory.format !== TRAJECTORY_FORMAT || trajectory.version !== 1) {
        throw new TrajectoryJobError('trajectory_output_invalid', 500);
      }
      if (collisionReport.format !== COLLISION_REPORT_FORMAT || collisionReport.version !== 1) {
        throw new TrajectoryJobError('collision_report_invalid', 500);
      }

      const collisionFree = collisionReport.collisionFree === true;
      const job = await writeJob({
        jobId,
        status: 'completed',
        process: 'success',
        cliStatusSource: statusPayload ? 'stdout' : 'output_files',
        collisionFree,
        committed: false,
        sceneKey,
        routeName,
        stem,
        mapBound,
        voxelEstimate,
        finitePointCount: bounds.finitePointCount,
        summary: collisionReport.summary || null,
        collisionIntervals: Array.isArray(collisionReport.collisionIntervals)
          ? collisionReport.collisionIntervals
          : [],
        createdAt: new Date().toISOString(),
        paths: {
          route: routePath,
          planner: plannerPath,
          trajectory: trajectoryPath,
          collisionReport: collisionReportPath,
          pcd: pcdPath,
        },
        hashes: { pcdSha256, plannerSha256, toolkitPackageSha256 },
      });
      logger[collisionFree ? 'info' : 'warn'](
        baseLogFields({
          route: 'TRAJECTORY_CLI',
          taskId: jobId,
          sceneKey,
          status: 'success',
          collisionFree,
          collisionIntervalCount: job.collisionIntervals.length,
          durationMs: Date.now() - startedAt,
          voxelEstimate,
          cliStatusSource: job.cliStatusSource,
        }),
        collisionFree ? 'Trajectory preview completed' : 'Trajectory preview found collision risks',
      );
      return await publicJobData(job);
    });
  }

  async function commit(jobId) {
    return enqueue(async () => {
      const job = await getJob(jobId);
      if (job.status !== 'completed') throw new TrajectoryJobError('trajectory_job_not_ready', 409);
      if (job.collisionFree !== true) throw new TrajectoryJobError('trajectory_collision_detected', 409);
      if (job.committed === true) return await publicJobData(job);

      const names = {
        route: job.routeName,
        planner: `${job.stem}.planner.json`,
        trajectory: `${job.stem}.trajectory.json`,
        collisionReport: `${job.stem}.collision_report.json`,
      };
      const routeDir = resolveRouteDir(job.sceneKey);
      await ensureDir(routeDir);
      const destinations = Object.fromEntries(
        Object.entries(names).map(([key, name]) => [key, path.join(routeDir, name)]),
      );
      for (const destination of Object.values(destinations)) {
        try {
          await fsp.access(destination);
          throw new TrajectoryJobError('route_asset_exists', 409);
        } catch (error) {
          if (error instanceof TrajectoryJobError) throw error;
          if (error?.code !== 'ENOENT') throw error;
        }
      }

      const trajectory = await readJson(job.paths.trajectory, 'trajectory_output_invalid');
      const stableSource = {
        routeFile: path.posix.join(job.sceneKey, 'route', names.route),
        pointcloudFile: path.posix.join(job.sceneKey, 'uav', `${job.sceneKey}.pcd`),
        plannerConfigFile: path.posix.join(job.sceneKey, 'route', names.planner),
      };
      trajectory.source = {
        ...stableSource,
        pcdSha256: job.hashes.pcdSha256,
        plannerSha256: job.hashes.plannerSha256,
        toolkitPackageSha256: job.hashes.toolkitPackageSha256,
      };
      const collisionReport = await readJson(job.paths.collisionReport, 'collision_report_invalid');
      collisionReport.source = stableSource;

      const created = [];
      try {
        await fsp.copyFile(job.paths.route, destinations.route, fs.constants.COPYFILE_EXCL);
        created.push(destinations.route);
        await fsp.copyFile(job.paths.planner, destinations.planner, fs.constants.COPYFILE_EXCL);
        created.push(destinations.planner);
        await fsp.writeFile(
          destinations.collisionReport,
          `${JSON.stringify(collisionReport, null, 2)}\n`,
          { encoding: 'utf8', flag: 'wx' },
        );
        created.push(destinations.collisionReport);
        await fsp.writeFile(destinations.trajectory, `${JSON.stringify(trajectory, null, 2)}\n`, {
          encoding: 'utf8',
          flag: 'wx',
        });
        created.push(destinations.trajectory);

        if (typeof registerRoute !== 'function') {
          throw new Error('registerRoute callback is required');
        }
        const registered = await registerRoute({
          sceneKey: job.sceneKey,
          fileName: names.route,
          filePath: destinations.route,
          source: 'trajectory_commit',
        });
        if (!registered?.ok) throw new Error(registered?.error || 'manifest_register_failed');
        job.committed = true;
        job.committedAt = new Date().toISOString();
        job.assetId = registered.id;
        await writeJob(job);
        return await publicJobData(job);
      } catch (error) {
        await Promise.all(created.map((filePath) => fsp.rm(filePath, { force: true }).catch(() => {})));
        if (error instanceof TrajectoryJobError) throw error;
        throw new TrajectoryJobError('trajectory_commit_failed', 500, error?.message || null);
      }
    });
  }

  return {
    cleanupExpiredJobs,
    commit,
    getJob: async (jobId) => await publicJobData(await getJob(jobId)),
    preview,
    toolPaths,
  };
}

module.exports = {
  COLLISION_REPORT_FORMAT,
  TRAJECTORY_FORMAT,
  TrajectoryJobError,
  createTrajectoryJobManager,
  defaultToolPaths,
  routeStem,
  safeRouteFileName,
  validateRoute,
};
