'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-routes-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const {
  registerRouteInManifest,
  loadManifest,
  loadTrajectoryJsonForAsset,
  extractFirstTotalDuration,
  readFirstTotalDurationForAsset,
  findRouteAssetByName,
  routeAssetFamilyPaths,
} = require('../features/library/libraryRoutes');
const { sceneRouteDir, ensureDir } = require('../features/scene/sceneStorage');
const { syncOneSceneFromUav } = require('../features/scene/sceneSync');

const ROUTE_BODY = {
  scene: { sceneKey: 'cube-1', sceneName: 'cube-1.pcd' },
  routeName: 'line01',
  waypoints: [{ x: 1, y: 2, z: 3, yaw: 0, time: 3, photo: false }],
};

test('registerRouteInManifest keeps original filename and stores UUID only in manifest id', async () => {
  const sceneKey = 'cube-1';
  const fileName = 'cube-1_line01_2026-08-24_153028.route.json';
  const routeDir = sceneRouteDir(sceneKey);
  await ensureDir(routeDir);
  const filePath = path.join(routeDir, fileName);
  await fsp.writeFile(filePath, JSON.stringify(ROUTE_BODY));

  const first = await registerRouteInManifest({
    sceneKey,
    fileName,
    filePath,
    source: 'test',
  });
  assert.equal(first.ok, true);
  assert.match(first.id, /^[a-f0-9-]{36}$/i);
  assert.equal(first.name, fileName);
  assert.equal(first.storedName, `${sceneKey}/route/${fileName}`);
  assert.equal(await fsp.access(filePath).then(() => true), true);
  assert.equal(
    fs.readdirSync(routeDir).some((name) => name.startsWith(`${first.id}__`)),
    false,
  );

  const manifest = await loadManifest();
  const entry = manifest.assets.find((a) => a.id === first.id);
  assert.ok(entry);
  assert.equal(entry.name, fileName);
  assert.equal(entry.storedName, `${sceneKey}/route/${fileName}`);

  const second = await registerRouteInManifest({
    sceneKey,
    fileName,
    filePath,
    source: 'test',
  });
  assert.equal(second.id, first.id);
  assert.equal((await loadManifest()).assets.filter((a) => a.storedName === first.storedName).length, 1);
});

test('syncRoutesFromUav does not prefix UUID onto copied route files', async () => {
  const sceneKey = 'map-route-1';
  const fileName = 'map-route-1_line01_2026-08-24_153028.route.json';
  const uavScene = path.join(runtimeDir, 'uav-scene-route', sceneKey);
  await fsp.mkdir(path.join(uavScene, 'route'), { recursive: true });
  await fsp.writeFile(path.join(uavScene, `${sceneKey}.pcd`), 'pcd-bytes');
  await fsp.writeFile(path.join(uavScene, 'route', fileName), JSON.stringify(ROUTE_BODY));

  const first = await syncOneSceneFromUav({
    ip: '10.0.0.1',
    port: '8071',
    uavId: 'u1',
    sceneKey,
    sceneFolderPath: uavScene,
    syncSessionId: 'sess-route-1',
    selection: {
      includePcd: true,
      includeMappingVideo: false,
      routeNames: null,
      inspectRelPaths: [],
    },
  });
  assert.equal(first.ok, true);
  assert.equal(first.routesCopied, 1);

  const destFile = path.join(sceneRouteDir(sceneKey), fileName);
  assert.equal(await fsp.readFile(destFile, 'utf8'), JSON.stringify(ROUTE_BODY));
  const names = fs.readdirSync(sceneRouteDir(sceneKey));
  assert.deepEqual(names, [fileName]);

  const second = await syncOneSceneFromUav({
    ip: '10.0.0.1',
    port: '8071',
    uavId: 'u1',
    sceneKey,
    sceneFolderPath: uavScene,
    syncSessionId: 'sess-route-2',
    selection: {
      includePcd: false,
      includeMappingVideo: false,
      routeNames: null,
      inspectRelPaths: [],
    },
  });
  assert.equal(second.ok, true);
  assert.equal(second.routesCopied, 0);
  assert.deepEqual(fs.readdirSync(sceneRouteDir(sceneKey)), [fileName]);
});

test('route asset family includes trajectory, report, and planner companions', () => {
  const routePath = path.join(
    runtimeDir,
    'scene',
    'alpha',
    'route',
    'alpha_line_2026-08-27_152200.route.json',
  );
  assert.deepEqual(
    routeAssetFamilyPaths(routePath).map((filePath) => path.basename(filePath)),
    [
      'alpha_line_2026-08-27_152200.route.json',
      'alpha_line_2026-08-27_152200.trajectory.json',
      'alpha_line_2026-08-27_152200.collision_report.json',
      'alpha_line_2026-08-27_152200.planner.json',
    ],
  );
});

test('wired sync copies trajectory JSON without registering it as a route asset', async () => {
  const sceneKey = 'map-route-companion';
  const routeName = `${sceneKey}_line_2026-08-27_152200.route.json`;
  const trajectoryName = `${sceneKey}_line_2026-08-27_152200.trajectory.json`;
  const uavScene = path.join(runtimeDir, 'uav-scene-route', sceneKey);
  await fsp.mkdir(path.join(uavScene, 'route'), { recursive: true });
  await fsp.writeFile(path.join(uavScene, `${sceneKey}.pcd`), 'pcd-bytes');
  await fsp.writeFile(path.join(uavScene, 'route', routeName), JSON.stringify(ROUTE_BODY));
  await fsp.writeFile(
    path.join(uavScene, 'route', trajectoryName),
    JSON.stringify({ format: 'tkfly_trajectory_coefficients_json', version: 1 }),
  );

  const result = await syncOneSceneFromUav({
    ip: '10.0.0.2',
    port: '8071',
    uavId: 'u2',
    sceneKey,
    sceneFolderPath: uavScene,
    syncSessionId: 'sess-route-companion',
    selection: {
      includePcd: true,
      includeMappingVideo: false,
      routeNames: null,
      inspectRelPaths: [],
    },
  });
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(path.join(sceneRouteDir(sceneKey), trajectoryName)), true);
  const assets = (await loadManifest()).assets.filter((asset) => asset.sceneKey === sceneKey);
  assert.equal(assets.length, 1);
  assert.equal(assets[0].name, routeName);
});

test('loadTrajectoryJsonForAsset reads companion coefficients by route stem', async () => {
  const sceneKey = 'traj-lookup';
  const stem = `${sceneKey}_line_2026-08-27_152200`;
  const routeName = `${stem}.route.json`;
  const routeDir = sceneRouteDir(sceneKey);
  await ensureDir(routeDir);
  const routePath = path.join(routeDir, routeName);
  await fsp.writeFile(routePath, JSON.stringify(ROUTE_BODY));
  await fsp.writeFile(
    path.join(routeDir, `${stem}.trajectory.json`),
    JSON.stringify({
      format: 'tkfly_trajectory_coefficients_json',
      version: 1,
      trajectories: [{ trajectoryIndex: 0, polynomials: [] }],
    }),
  );
  const registered = await registerRouteInManifest({
    sceneKey,
    fileName: routeName,
    filePath: routePath,
    source: 'test',
  });
  assert.equal(registered.ok, true);
  const asset = await findRouteAssetByName({ routeName, sceneKey });
  assert.ok(asset);
  const loaded = await loadTrajectoryJsonForAsset(asset);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.trajectoryJson.format, 'tkfly_trajectory_coefficients_json');
  assert.equal(loaded.trajectoryJson.trajectories.length, 1);
});

test('extractFirstTotalDuration uses the first totalDuration in the trajectory JSON', () => {
  assert.equal(
    extractFirstTotalDuration(
      JSON.stringify({
        format: 'tkfly_trajectory_coefficients_json',
        version: 1,
        totalDuration: 8.42,
        trajectories: [{ trajectoryIndex: 0, totalDuration: 3.1, polynomials: [] }],
      }),
    ),
    8.42,
  );
  assert.equal(extractFirstTotalDuration('{"trajectories":[]}'), null);
});

test('readFirstTotalDurationForAsset reads companion trajectory root totalDuration', async () => {
  const sceneKey = 'traj-duration';
  const stem = `${sceneKey}_line_2026-09-15_160000`;
  const routeName = `${stem}.route.json`;
  const routeDir = sceneRouteDir(sceneKey);
  await ensureDir(routeDir);
  const routePath = path.join(routeDir, routeName);
  await fsp.writeFile(routePath, JSON.stringify(ROUTE_BODY));
  await fsp.writeFile(
    path.join(routeDir, `${stem}.trajectory.json`),
    JSON.stringify({
      format: 'tkfly_trajectory_coefficients_json',
      version: 1,
      totalDuration: 31.25,
      trajectories: [{ trajectoryIndex: 0, totalDuration: 12.5, polynomials: [] }],
    }),
  );
  const registered = await registerRouteInManifest({
    sceneKey,
    fileName: routeName,
    filePath: routePath,
    source: 'test',
  });
  assert.equal(registered.ok, true);
  const asset = await findRouteAssetByName({ routeName, sceneKey });
  assert.ok(asset);
  assert.equal(await readFirstTotalDurationForAsset(asset), 31.25);
  assert.equal(await readFirstTotalDurationForAsset({ ...asset, name: 'missing.route.json', storedName: `${sceneKey}/route/missing.route.json` }), null);
});
