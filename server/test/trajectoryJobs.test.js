'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const { computePcdBounds } = require('../features/trajectory/pcdBounds');
const { createTrajectoryJobManager } = require('../features/trajectory/trajectoryJobs');

const ASCII_PCD = `VERSION .7
FIELDS intensity x y z
SIZE 4 4 4 4
TYPE F F F F
COUNT 1 1 1 1
WIDTH 2
HEIGHT 1
POINTS 2
DATA ascii
1 -2 3 4
2 8 -1 6
`;

test('computePcdBounds reads XYZ fields from ASCII PCD', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'pcd-bounds-'));
  const filePath = path.join(root, 'scene.pcd');
  await fsp.writeFile(filePath, ASCII_PCD, 'utf8');
  try {
    const result = await computePcdBounds(filePath);
    assert.deepEqual(result.min, [-2, -1, 4]);
    assert.deepEqual(result.max, [8, 3, 6]);
    assert.equal(result.finitePointCount, 2);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('computePcdBounds reads XYZ fields from binary PCD', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'pcd-bounds-binary-'));
  const filePath = path.join(root, 'scene.pcd');
  const header = Buffer.from(
    `VERSION .7
FIELDS x y z rgb
SIZE 4 4 4 4
TYPE F F F U
COUNT 1 1 1 1
WIDTH 2
HEIGHT 1
POINTS 2
DATA binary
`,
    'ascii',
  );
  const points = Buffer.alloc(32);
  points.writeFloatLE(-4, 0);
  points.writeFloatLE(7, 4);
  points.writeFloatLE(2, 8);
  points.writeUInt32LE(0xffffff, 12);
  points.writeFloatLE(6, 16);
  points.writeFloatLE(-3, 20);
  points.writeFloatLE(9, 24);
  points.writeUInt32LE(0, 28);
  await fsp.writeFile(filePath, Buffer.concat([header, points]));
  try {
    const result = await computePcdBounds(filePath);
    assert.deepEqual(result.min, [-4, -3, 2]);
    assert.deepEqual(result.max, [6, 7, 9]);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('trajectory job previews, commits immutable four-file asset, and records hashes', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trajectory-jobs-'));
  const jobsRoot = path.join(root, 'jobs');
  const sceneRoot = path.join(root, 'scene');
  const pcdPath = path.join(root, 'scene.pcd');
  const executable = path.join(root, 'uav-trajectory.exe');
  const plannerConfig = path.join(root, 'planner.json');
  const packageJson = path.join(root, 'package.json');
  await Promise.all([
    fsp.writeFile(pcdPath, ASCII_PCD, 'utf8'),
    fsp.writeFile(executable, 'fake executable'),
    fsp.writeFile(packageJson, '{"name":"test-tool"}'),
    fsp.writeFile(
      plannerConfig,
      JSON.stringify({
        uav_pla_con: {
          VoxelWidth: 0.5,
          DilateRadius: 0.2,
          RuninDis: 1,
          MapBound: [0, 1, 0, 1, 0, 1],
        },
      }),
    ),
  ]);

  const manager = createTrajectoryJobManager({
    jobsRoot,
    toolPaths: { executable, plannerConfig, packageJson },
    resolveMissionPcdPath: async () => pcdPath,
    sceneRouteDir: (sceneKey) => path.join(sceneRoot, sceneKey, 'route'),
    runTool: async (_executable, requestFile) => {
      const request = JSON.parse(await fsp.readFile(requestFile, 'utf8'));
      await fsp.writeFile(
        request.trajectoryOutput,
        JSON.stringify({
          format: 'tkfly_trajectory_coefficients_json',
          version: 1,
          trajectories: [],
          source: {},
        }),
      );
      await fsp.writeFile(
        request.collisionReportOutput,
        JSON.stringify({
          format: 'tkfly_trajectory_collision_report',
          version: 1,
          collisionFree: true,
          summary: { collisionIntervalCount: 0 },
          collisionIntervals: [],
        }),
      );
      return {
        // Released Windows builds can omit the documented stdout status despite writing
        // both valid output files and exiting successfully.
        stdout: '',
        stderr: '',
      };
    },
    registerRoute: async ({ sceneKey, fileName }) => ({
      ok: true,
      id: 'asset-1',
      storedName: `${sceneKey}/route/${fileName}`,
    }),
  });

  try {
    const preview = await manager.preview({
      originalName: 'alpha_route_2026-08-27_152200.route.json',
      routeJson: {
        scene: { sceneKey: 'alpha' },
        routeName: 'route',
        waypoints: [
          { id: 1, x: 0, y: 0, z: 1, yaw: 0, photo: false, vel: 1 },
          { id: 2, x: 1, y: 1, z: 1, yaw: 0, photo: true, vel: 1 },
        ],
      },
    });
    assert.equal(preview.collisionFree, true);
    assert.equal(preview.trajectoryAccepted, false);
    assert.deepEqual(preview.mapBound, [-2, 8, -1, 3, 4, 6]);
    assert.ok(preview.trajectory);
    assert.equal(preview.trajectory.format, 'tkfly_trajectory_coefficients_json');
    assert.deepEqual(preview.trajectory.trajectories, []);

    const statusPath = path.join(jobsRoot, preview.jobId, 'status.json');
    const status = JSON.parse(await fsp.readFile(statusPath, 'utf8'));
    assert.match(status.hashes.pcdSha256, /^[a-f0-9]{64}$/);
    assert.match(status.hashes.plannerSha256, /^[a-f0-9]{64}$/);
    assert.match(status.hashes.toolkitPackageSha256, /^[a-f0-9]{64}$/);
    assert.equal(status.paths.pcd, pcdPath);
    assert.equal(status.collisionFree, true);
    assert.equal(status.cliStatusSource, 'output_files');

    const committed = await manager.commit(preview.jobId);
    assert.equal(committed.trajectoryAccepted, true);
    assert.equal(committed.assetId, 'asset-1');
    const routeDir = path.join(sceneRoot, 'alpha', 'route');
    assert.deepEqual(
      (await fsp.readdir(routeDir)).sort(),
      [
        'alpha_route_2026-08-27_152200.collision_report.json',
        'alpha_route_2026-08-27_152200.planner.json',
        'alpha_route_2026-08-27_152200.route.json',
        'alpha_route_2026-08-27_152200.trajectory.json',
      ],
    );
    const trajectory = JSON.parse(
      await fsp.readFile(
        path.join(routeDir, 'alpha_route_2026-08-27_152200.trajectory.json'),
        'utf8',
      ),
    );
    assert.equal(trajectory.source.pcdSha256, status.hashes.pcdSha256);
    assert.equal(trajectory.source.plannerSha256, status.hashes.plannerSha256);
    assert.equal(
      trajectory.source.toolkitPackageSha256,
      status.hashes.toolkitPackageSha256,
    );
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});
