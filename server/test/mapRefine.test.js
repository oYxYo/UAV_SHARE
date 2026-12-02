'use strict';

const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-refine-'));
process.env.APP_RUNTIME_DIR = runtimeDir;

const { createMapRefineRunner, MapRefineError } = require('../features/scene/mapRefine');
const {
  ensureDir,
  fileHasContent,
  readSceneMeta,
  sceneMetadatasDir,
  sceneUavPcdPath,
  hasSceneMetadatas,
  sceneRefinedPcdPath,
  resolveMissionPcdPath,
  summarizeScene,
  listScenesByRole,
  writeSceneMeta,
} = require('../features/scene/sceneStorage');
const {
  isRefinedScenePcd,
} = require('../features/scene/sceneSyncFileOps');
const { backupRefinedPcd, backupRefinedSceneToUav, metadatasPullItem, syncOneSceneFromUav } = require('../features/scene/sceneSync');

async function writeMission(sceneKey, bytes = 'origin-pcd') {
  const pcdPath = sceneUavPcdPath(sceneKey);
  await ensureDir(path.dirname(pcdPath));
  await fsp.writeFile(pcdPath, bytes);
  await writeSceneMeta(sceneKey, {
    mission: {
      available: true,
      origin: 'uav_wired_sync',
      pcdPath: `uav/${sceneKey}.pcd`,
    },
  });
}

test('refine reads scene metadatas and publishes pcd, checksum, and vynor', async () => {
  const sceneKey = 'park';
  await writeMission(sceneKey);
  await ensureDir(sceneMetadatasDir(sceneKey));
  await fsp.writeFile(path.join(sceneMetadatasDir(sceneKey), 'metadata.csv'), 'timestamp\n');
  let requestedInput = '';

  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs'),
    runTool: async (_executable, requestFile) => {
      const request = JSON.parse(await fsp.readFile(requestFile, 'utf8'));
      requestedInput = request.inputSceneDirectory;
      const inputName = path.basename(request.inputSceneDirectory);
      const outputDir = request.outputSceneDirectory;
      await fsp.mkdir(path.join(outputDir, 'dense'), { recursive: true });
      await fsp.mkdir(path.join(outputDir, 'vynor'), { recursive: true });
      const pcdName = `${inputName}.pcd`;
      const body = 'refined-pcd';
      await fsp.writeFile(path.join(outputDir, pcdName), body);
      await fsp.writeFile(
        path.join(outputDir, `${pcdName}.sha256.json`),
        `${JSON.stringify({
          algorithm: 'SHA-256',
          fileName: pcdName,
          size: Buffer.byteLength(body),
          sha256: 'a'.repeat(64),
        }, null, 2)}\n`,
      );
      await fsp.writeFile(path.join(outputDir, 'vynor', 'database.vynor'), 'db');
      await fsp.writeFile(path.join(outputDir, 'dense', `${inputName}_dense.pcd`), 'dense');
      return { stdout: `${JSON.stringify({ ok: true, sceneName: inputName })}\n`, stderr: '' };
    },
  });

  const started = await runner.start(sceneKey);
  assert.equal(started.status, 'running');
  await runner.wait(sceneKey);
  const finished = runner.get(sceneKey);
  assert.equal(finished.status, 'succeeded');
  assert.match(requestedInput.replace(/\\/g, '/'), /\/park$/);
  assert.equal(await fsp.readFile(sceneRefinedPcdPath(sceneKey), 'utf8'), 'refined-pcd');
  const checksum = JSON.parse(await fsp.readFile(`${sceneRefinedPcdPath(sceneKey)}.sha256.json`, 'utf8'));
  assert.equal(checksum.fileName, 'park.pcd');
  assert.equal(checksum.sha256, 'a'.repeat(64));
  assert.equal(Object.hasOwn(checksum, 'source'), false);
  assert.equal(
    await fsp.readFile(path.join(path.dirname(sceneRefinedPcdPath(sceneKey)), 'vynor', 'database.vynor'), 'utf8'),
    'db',
  );
  assert.equal(
    await fileHasContent(path.join(path.dirname(sceneRefinedPcdPath(sceneKey)), 'dense', 'park_dense.pcd')),
    false,
  );
  assert.equal(await fsp.readFile(sceneUavPcdPath(sceneKey), 'utf8'), 'origin-pcd');
});

test('refine rejects a mission scene that has no metadatas', async () => {
  await writeMission('nometa');
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-nometa'),
    runTool: async () => {
      throw new Error('should not run');
    },
  });
  await assert.rejects(runner.start('nometa'), (error) => {
    assert.ok(error instanceof MapRefineError);
    assert.equal(error.code, 'refine_input_missing');
    return true;
  });
});

test('scene summary exposes a refined role when the optimized pcd exists', async () => {
  const sceneKey = 'badge-src';
  await writeMission(sceneKey, 'from-uav');
  const before = await summarizeScene(sceneKey);
  assert.equal(before.refined.available, false);
  assert.equal(before.refined.pcdSize, null);

  await ensureDir(path.dirname(sceneRefinedPcdPath(sceneKey)));
  await fsp.writeFile(sceneRefinedPcdPath(sceneKey), 'from-refined');
  const after = await summarizeScene(sceneKey);
  assert.equal(after.refined.available, true);
  assert.equal(after.refined.pcdSize, Buffer.byteLength('from-refined'));
  assert.equal(after.mission.available, true);
  assert.equal(after.metadatas.available, false);

  await writeSceneMeta('refined-only', {
    mission: { available: false },
    preview: { available: false },
  });
  const onlyKey = 'refined-only';
  await ensureDir(path.dirname(sceneRefinedPcdPath(onlyKey)));
  await fsp.writeFile(sceneRefinedPcdPath(onlyKey), 'only-refined');
  const listed = await listScenesByRole('all');
  assert.equal(listed.some((scene) => scene.sceneKey === onlyKey && scene.refined.available), true);
});

test('route planning prefers refined pcd and falls back to uav', async () => {
  const sceneKey = 'plan-src';
  await writeMission(sceneKey, 'from-uav');
  assert.equal(await resolveMissionPcdPath(sceneKey), sceneUavPcdPath(sceneKey));

  await ensureDir(path.dirname(sceneRefinedPcdPath(sceneKey)));
  await fsp.writeFile(sceneRefinedPcdPath(sceneKey), 'from-refined');
  assert.equal(await resolveMissionPcdPath(sceneKey), sceneRefinedPcdPath(sceneKey));
});

test('route planning accepts a refined-only scene and rejects preview-only', async () => {
  const refinedOnly = 'refined-route';
  await writeSceneMeta(refinedOnly, {
    mission: { available: false },
    preview: { available: false },
  });
  await ensureDir(path.dirname(sceneRefinedPcdPath(refinedOnly)));
  await fsp.writeFile(sceneRefinedPcdPath(refinedOnly), 'only-refined');
  assert.equal(await resolveMissionPcdPath(refinedOnly), sceneRefinedPcdPath(refinedOnly));

  const previewOnly = 'preview-route';
  await writeSceneMeta(previewOnly, {
    mission: { available: false },
    preview: { available: true, origin: 'ws_mapping', pcdPath: `preview/${previewOnly}.pcd` },
  });
  const previewDir = path.join(runtimeDir, 'scene', previewOnly, 'preview');
  await ensureDir(previewDir);
  await fsp.writeFile(path.join(previewDir, `${previewOnly}.pcd`), 'preview-pcd');
  assert.equal(await resolveMissionPcdPath(previewOnly), null);

  const listed = (await listScenesByRole('route')).map((scene) => scene.sceneKey);
  assert.equal(listed.includes(refinedOnly), true);
  assert.equal(listed.includes(previewOnly), false);
});

test('refine starts from metadatas without a mission point cloud', async () => {
  const sceneKey = 'obs-only';
  await ensureDir(sceneMetadatasDir(sceneKey));
  await fsp.writeFile(path.join(sceneMetadatasDir(sceneKey), 'metadata.csv'), 'timestamp\n');
  assert.equal(await hasSceneMetadatas(sceneKey), true);
  const summary = await summarizeScene(sceneKey);
  assert.equal(summary.metadatas.available, true);
  assert.equal(summary.mission.available, false);

  let requestedInput = '';
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-obs-only'),
    runTool: async (_executable, requestFile) => {
      const request = JSON.parse(await fsp.readFile(requestFile, 'utf8'));
      requestedInput = request.inputSceneDirectory;
      const outputDir = request.outputSceneDirectory;
      await fsp.mkdir(outputDir, { recursive: true });
      await fsp.writeFile(path.join(outputDir, `${sceneKey}.pcd`), 'refined-pcd');
      return { stdout: `${JSON.stringify({ ok: true, sceneName: sceneKey })}\n`, stderr: '' };
    },
  });
  const started = await runner.start(sceneKey);
  assert.equal(started.status, 'running');
  await runner.wait(sceneKey);
  assert.equal(runner.get(sceneKey).status, 'succeeded');
  assert.match(requestedInput.replace(/\\/g, '/'), /\/obs-only$/);
});

async function seedMetadatas(sceneKey) {
  await ensureDir(sceneMetadatasDir(sceneKey));
  await fsp.writeFile(path.join(sceneMetadatasDir(sceneKey), 'metadata.csv'), 'timestamp\n');
}

function successfulRefineTool(sceneKey) {
  return async (_executable, requestFile) => {
    const request = JSON.parse(await fsp.readFile(requestFile, 'utf8'));
    const outputDir = request.outputSceneDirectory;
    await fsp.mkdir(path.join(outputDir, 'vynor'), { recursive: true });
    await fsp.writeFile(path.join(outputDir, `${sceneKey}.pcd`), 'refined-pcd');
    await fsp.writeFile(path.join(outputDir, `${sceneKey}.pcd.sha256.json`), '{}\n');
    await fsp.writeFile(path.join(outputDir, 'vynor', 'database.vynor'), 'db');
    return { stdout: `${JSON.stringify({ ok: true })}\n`, stderr: '' };
  };
}

test('refine backups the optimized cloud after success and keeps running until that finishes', async () => {
  const sceneKey = 'refine-backup-ok';
  await seedMetadatas(sceneKey);
  const calls = [];
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-backup-ok'),
    runTool: successfulRefineTool(sceneKey),
    backupRefined: async ({ sceneKey: key, ip }) => {
      const current = runner.get(key);
      calls.push({ key, ip, status: current && current.status, phase: current && current.phase });
      return { reachable: true, action: 'added', error: null };
    },
  });
  await runner.start(sceneKey, { ip: '10.1.2.3' });
  await runner.wait(sceneKey);
  const finished = runner.get(sceneKey);
  assert.equal(finished.status, 'succeeded');
  assert.equal(finished.phase, null);
  assert.deepEqual(finished.backup, { reachable: true, action: 'added', error: null });
  assert.deepEqual(calls, [{ key: sceneKey, ip: '10.1.2.3', status: 'running', phase: 'backup' }]);
});

test('refine still succeeds when the drone network folder is unreachable', async () => {
  const sceneKey = 'refine-backup-offline';
  await seedMetadatas(sceneKey);
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-backup-offline'),
    runTool: successfulRefineTool(sceneKey),
    backupRefined: async () => ({ reachable: false, action: null, error: 'network_unreachable' }),
  });
  await runner.start(sceneKey, { ip: '10.1.2.4' });
  await runner.wait(sceneKey);
  const finished = runner.get(sceneKey);
  assert.equal(finished.status, 'succeeded');
  assert.equal(await fsp.readFile(sceneRefinedPcdPath(sceneKey), 'utf8'), 'refined-pcd');
  assert.deepEqual(finished.backup, { reachable: false, action: null, error: 'network_unreachable' });
});

test('refine keeps the local result when backup throws', async () => {
  const sceneKey = 'refine-backup-throw';
  await seedMetadatas(sceneKey);
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-backup-throw'),
    runTool: successfulRefineTool(sceneKey),
    backupRefined: async () => {
      throw new Error('share write failed');
    },
  });
  await runner.start(sceneKey, { ip: '10.1.2.5' });
  await runner.wait(sceneKey);
  const finished = runner.get(sceneKey);
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.backup, { reachable: false, action: null, error: 'backup_failed' });
});

test('refine does not backup when optimization fails', async () => {
  const sceneKey = 'refine-backup-skip';
  await seedMetadatas(sceneKey);
  let called = false;
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-backup-skip'),
    runTool: async () => {
      const error = new Error('missing tool');
      error.code = 'ENOENT';
      throw error;
    },
    backupRefined: async () => {
      called = true;
      return { reachable: true, action: 'added', error: null };
    },
  });
  await runner.start(sceneKey, { ip: '10.1.2.6' });
  await runner.wait(sceneKey);
  assert.equal(runner.get(sceneKey).status, 'failed');
  assert.equal(called, false);
});

test('backup does not touch the network when no drone address is known', async () => {
  const missing = await backupRefinedSceneToUav({ sceneKey: 'no-uav-backup', ip: '  ' });
  assert.deepEqual(missing, { reachable: false, action: null, error: 'no_uav' });

  await writeSceneMeta('bad-uav-key', {
    mission: { available: true, uavKey: 'not-an-ip' },
  });
  const malformed = await backupRefinedSceneToUav({ sceneKey: 'bad-uav-key' });
  assert.deepEqual(malformed, { reachable: false, action: null, error: 'no_uav' });
});

test('refine rejects a scene that has no metadatas', async () => {
  const runner = createMapRefineRunner({
    jobsRoot: path.join(runtimeDir, 'jobs-bare'),
    runTool: async () => {
      throw new Error('should not run');
    },
  });
  await assert.rejects(runner.start('bare'), (error) => {
    assert.ok(error instanceof MapRefineError);
    assert.equal(error.code, 'refine_input_missing');
    return true;
  });
});

test('sync skips a UAV point cloud marked source=refined', async () => {
  const sceneKey = 'relay';
  const uavFolder = path.join(runtimeDir, 'share', sceneKey);
  await ensureDir(uavFolder);
  const body = 'refined-on-uav';
  await fsp.writeFile(path.join(uavFolder, `${sceneKey}.pcd`), body);
  await fsp.writeFile(
    path.join(uavFolder, `${sceneKey}.pcd.sha256.json`),
    `${JSON.stringify({
      algorithm: 'SHA-256',
      fileName: `${sceneKey}.pcd`,
      size: Buffer.byteLength(body),
      sha256: 'b'.repeat(64),
      source: 'refined',
    })}\n`,
  );

  const result = await syncOneSceneFromUav({
    ip: '10.0.0.8',
    port: '8071',
    sceneKey,
    sceneFolderPath: uavFolder,
    syncSessionId: 'sync-refined',
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'skipped');
  assert.equal(await fileHasContent(sceneUavPcdPath(sceneKey)), false);
  const meta = await readSceneMeta(sceneKey);
  assert.equal(meta.mission.available, false);
  assert.equal(await isRefinedScenePcd(path.join(uavFolder, `${sceneKey}.pcd`)), true);
});

test('isRefinedScenePcd ignores a marker whose size does not match the file', async () => {
  const dir = path.join(runtimeDir, 'stale-marker');
  await ensureDir(dir);
  const pcdPath = path.join(dir, 'stale.pcd');
  await fsp.writeFile(pcdPath, 'abcd');
  await fsp.writeFile(
    `${pcdPath}.sha256.json`,
    `${JSON.stringify({
      algorithm: 'SHA-256',
      fileName: 'stale.pcd',
      size: 99,
      sha256: 'c'.repeat(64),
      source: 'refined',
    })}\n`,
  );
  assert.equal(await isRefinedScenePcd(pcdPath), false);
});

test('backup copies refined checksum and vynor when checksums differ', async () => {
  const sceneKey = 'push-me';
  const srcPcd = sceneRefinedPcdPath(sceneKey);
  await ensureDir(path.dirname(srcPcd));
  const body = Buffer.from('refined-to-push');
  await fsp.writeFile(srcPcd, body);
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const localRecord = {
    algorithm: 'SHA-256',
    fileName: `${sceneKey}.pcd`,
    size: body.length,
    sha256,
  };
  await fsp.writeFile(`${srcPcd}.sha256.json`, `${JSON.stringify(localRecord, null, 2)}\n`);
  await ensureDir(path.join(path.dirname(srcPcd), 'vynor'));
  await fsp.writeFile(path.join(path.dirname(srcPcd), 'vynor', 'database.vynor'), 'db');

  const destDir = path.join(runtimeDir, 'uav-share', sceneKey);
  const destPcd = path.join(destDir, `${sceneKey}.pcd`);
  await ensureDir(destDir);
  await fsp.writeFile(destPcd, 'old-cloud');
  await fsp.writeFile(
    `${destPcd}.sha256.json`,
    `${JSON.stringify({ ...localRecord, sha256: 'c'.repeat(64), size: 9 }, null, 2)}\n`,
  );

  const backedUp = await backupRefinedPcd(sceneKey, destPcd);
  assert.equal(backedUp.action, 'updated');
  assert.equal(await fsp.readFile(destPcd, 'utf8'), 'refined-to-push');
  const remote = JSON.parse(await fsp.readFile(`${destPcd}.sha256.json`, 'utf8'));
  assert.equal(Object.hasOwn(remote, 'source'), false);
  assert.equal(remote.sha256, sha256);
  assert.equal(remote.size, body.length);
  assert.equal(await fsp.readFile(path.join(destDir, 'vynor', 'database.vynor'), 'utf8'), 'db');
  const local = JSON.parse(await fsp.readFile(`${srcPcd}.sha256.json`, 'utf8'));
  assert.equal(Object.hasOwn(local, 'source'), false);

  const again = await backupRefinedPcd(sceneKey, destPcd);
  assert.equal(again.action, 'skipped');
});

test('sync lists metadatas as one folder and copies it beside uav', async () => {
  const sceneKey = 'obs';
  const uavFolder = path.join(runtimeDir, 'share-obs', sceneKey);
  await ensureDir(path.join(uavFolder, 'metadatas', 'clouds'));
  await fsp.writeFile(path.join(uavFolder, 'metadatas', 'metadata.csv'), 'timestamp\n');
  await fsp.writeFile(path.join(uavFolder, 'metadatas', 'clouds', '1.pcd'), 'frame');
  await fsp.writeFile(path.join(uavFolder, `${sceneKey}.pcd`), 'origin');

  const listed = await metadatasPullItem(sceneKey, uavFolder);
  assert.equal(listed.kind, 'metadatas');
  assert.equal(listed.label, 'metadatas/');
  assert.equal(listed.relPath, 'metadatas');

  const result = await syncOneSceneFromUav({
    ip: '10.0.0.10',
    port: '8071',
    sceneKey,
    sceneFolderPath: uavFolder,
    syncSessionId: 'sync-meta',
    selection: {
      includePcd: true,
      includeMetadatas: true,
      includeMappingVideo: false,
      routeNames: [],
      inspectRelPaths: [],
    },
  });
  assert.equal(result.ok, true);
  assert.equal(
    await fsp.readFile(path.join(sceneMetadatasDir(sceneKey), 'clouds', '1.pcd'), 'utf8'),
    'frame',
  );
  assert.equal(await metadatasPullItem(sceneKey, uavFolder), null);
});

test('sync skips a UAV point cloud whose checksum matches local refined', async () => {
  const sceneKey = 'backed';
  const body = 'same-refined';
  const record = {
    algorithm: 'SHA-256',
    fileName: `${sceneKey}.pcd`,
    size: Buffer.byteLength(body),
    sha256: 'd'.repeat(64),
  };
  const refined = sceneRefinedPcdPath(sceneKey);
  await ensureDir(path.dirname(refined));
  await fsp.writeFile(refined, body);
  await fsp.writeFile(`${refined}.sha256.json`, `${JSON.stringify(record)}\n`);
  const uavFolder = path.join(runtimeDir, 'share-backed', sceneKey);
  await ensureDir(uavFolder);
  await fsp.writeFile(path.join(uavFolder, `${sceneKey}.pcd`), body);
  await fsp.writeFile(path.join(uavFolder, `${sceneKey}.pcd.sha256.json`), `${JSON.stringify(record)}\n`);

  const result = await syncOneSceneFromUav({
    ip: '10.0.0.11',
    port: '8071',
    sceneKey,
    sceneFolderPath: uavFolder,
    syncSessionId: 'sync-match',
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'skipped');
  assert.equal(await fileHasContent(sceneUavPcdPath(sceneKey)), false);
});
