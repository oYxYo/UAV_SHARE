'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const { createPointcloudPipeline } = require('../features/pointcloud/pointcloudPipeline');

function makeBinaryPcd({ fields = ['x', 'y', 'z'], points = 1, byte = 1 } = {}) {
  const sizes = fields.map(() => 4);
  const payload = Buffer.alloc(fields.length * 4 * points, byte);
  return Buffer.concat([
    Buffer.from(
      [
        'VERSION .7',
        `FIELDS ${fields.join(' ')}`,
        `SIZE ${sizes.join(' ')}`,
        `TYPE ${fields.map(() => 'F').join(' ')}`,
        `COUNT ${fields.map(() => 1).join(' ')}`,
        `WIDTH ${points}`,
        'HEIGHT 1',
        `POINTS ${points}`,
        'DATA binary',
        '',
      ].join('\n'),
      'ascii',
    ),
    payload,
  ]);
}

async function createHarness(t, options = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pointcloud-pipeline-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const clients = new Set();
  const mappingTasks = new Map();
  const inspectMeta = new Map();
  const stats = [];
  const warnings = [];
  const previewUpdates = [];
  let inferredTaskId = options.inferredTaskId || null;
  const sceneStorage = {
    sanitizeSceneKey: (value) => String(value || '').trim().toLowerCase(),
    sceneDir: (key) => path.join(root, 'scene', key),
    scenePreviewDir: (key) => path.join(root, 'scene', key, 'preview'),
    sceneInspectTaskDir: (key, taskId) =>
      path.join(root, 'scene', key, 'inspect-result', taskId),
    sceneInspectPointcloudDir: (key, taskId) =>
      path.join(root, 'scene', key, 'inspect-result', taskId, 'pointcloud-chunks'),
    sceneInspectPointcloudIndexPath: (key, taskId) =>
      path.join(root, 'scene', key, 'inspect-result', taskId, 'pointcloud-chunks', 'index.json'),
    sceneMappingPointcloudDir: (key) =>
      path.join(root, 'scene', key, 'preview', 'mapping-pointcloud'),
    sceneMappingIndexPath: (key) => path.join(root, 'scene', key, 'preview', 'index.json'),
    scenePreviewPcdPath: (key) => path.join(root, 'scene', key, 'preview', `${key}.pcd`),
    ensureDir: (target) => fs.promises.mkdir(target, { recursive: true }),
    updatePreviewMetaFromMapping: async (key, data) => {
      previewUpdates.push({ key, data });
    },
  };
  const pipeline = createPointcloudPipeline({
    fsp: options.fsp,
    logger: {
      debug() {},
      warn(fields, message) {
        warnings.push({ fields, message });
      },
      error() {},
    },
    normalizeSerialNumber: (value) => String(value || '').trim().toUpperCase(),
    getUavKey: (meta) => String(meta.serialNumber || '').trim().toUpperCase(),
    resolveTaskId: (_key, explicit) => explicit || inferredTaskId,
    getMappingTask: (taskId) => mappingTasks.get(taskId) || null,
    updatePointcloudStats: (taskId, timestamp) => stats.push({ taskId, timestamp }),
    getInspectTaskSceneMeta: (uavKey, taskId) => inspectMeta.get(`${uavKey}::${taskId}`) || null,
    getClients: () => clients,
    resolveClientUavKey: ({ serialNumber }) => String(serialNumber || '').trim().toUpperCase(),
    webSocketOpenState: 1,
    sceneStorage,
    now: () => '2026-07-30T00:00:00.000Z',
  });
  return {
    root,
    clients,
    mappingTasks,
    inspectMeta,
    stats,
    warnings,
    previewUpdates,
    pipeline,
    setInferredTaskId(value) {
      inferredTaskId = value;
    },
  };
}

function fakeClient() {
  return {
    readyState: 1,
    sent: [],
    send(value) {
      this.sent.push(value);
    },
  };
}

test('pairs metadata and binary frames FIFO and ignores orphans', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'sn-1', ip: '1.2.3.4', port: 9000 };
  const client = fakeClient();
  h.clients.add(client);
  h.pipeline.addClient(client);
  h.pipeline.queueMetadata(meta, { chunkIndex: 3, marker: 'first' });
  h.pipeline.queueMetadata(meta, { chunkIndex: 4, marker: 'second' });

  const first = await h.pipeline.processBinaryFrame(meta, Buffer.from('first'));
  const second = await h.pipeline.processBinaryFrame(meta, Buffer.from('second'));
  const orphan = await h.pipeline.processBinaryFrame(meta, Buffer.from('orphan'));

  assert.equal(first.metadata.marker, 'first');
  assert.equal(second.metadata.marker, 'second');
  assert.equal(orphan.reason, 'orphan_binary_frame');
  assert.equal(client.sent.length, 4);
  assert.equal(h.pipeline.getStateSnapshot().pendingFrames, 0);
});

test('explicit taskId wins over inferred taskId and inferred value is captured at metadata time', async (t) => {
  const h = await createHarness(t, { inferredTaskId: 'TASK_MAPPING_INFERRED' });
  const meta = { serialNumber: 'SN-2', ip: '1.2.3.5', port: 9000 };
  h.pipeline.queueMetadata(meta, { taskId: 'TASK_MAPPING_EXPLICIT' });
  h.pipeline.queueMetadata(meta, {});
  h.setInferredTaskId('TASK_MAPPING_LATER');

  const explicit = await h.pipeline.processBinaryFrame(meta, Buffer.from('raw'));
  const inferred = await h.pipeline.processBinaryFrame(meta, Buffer.from('raw'));

  assert.equal(explicit.metadata.taskId, 'TASK_MAPPING_EXPLICIT');
  assert.equal(inferred.metadata.taskId, 'TASK_MAPPING_INFERRED');
  assert.deepEqual(
    h.stats.map((entry) => entry.taskId),
    ['TASK_MAPPING_EXPLICIT', 'TASK_MAPPING_INFERRED'],
  );
});

test('persists inspect chunks and merges them only after the task finishes', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'SN-I', ip: '1.2.3.6', port: 9000 };
  const taskId = 'TASK_INSPECT_ONE';
  h.inspectMeta.set(`SN-I::${taskId}`, { sceneKey: 'alpha', taskId });
  await h.pipeline.onInspectTaskStarted({ uavKey: 'SN-I', taskId, sceneKey: 'alpha' });
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 0 });
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 1 });
  await Promise.all([
    h.pipeline.processBinaryFrame(meta, makeBinaryPcd({ byte: 1 })),
    h.pipeline.processBinaryFrame(meta, makeBinaryPcd({ points: 2, byte: 2 })),
  ]);

  const taskDir = path.join(h.root, 'scene', 'alpha', 'inspect-result', taskId);
  const mergedPath = path.join(taskDir, '点云.pcd');
  assert.equal(fs.existsSync(mergedPath), false);
  assert.equal(
    (await fs.promises.readFile(path.join(taskDir, 'pointcloud-chunks', '0.pcd'))).equals(
      makeBinaryPcd({ byte: 1 }),
    ),
    true,
  );

  await h.pipeline.onInspectTaskFinished({ uavKey: 'SN-I', taskId, sceneKey: 'alpha' });
  const output = await fs.promises.readFile(mergedPath);
  assert.match(output.toString('ascii'), /^POINTS 3$/m);
});

test('mapping writes raw chunks and index, then merges preview after the task finishes', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'SN-M', ip: '1.2.3.7', port: 9000 };
  const taskId = 'TASK_MAPPING_ONE';
  h.mappingTasks.set(taskId, { taskId, mapName: 'Map-One' });
  await h.pipeline.onMappingTaskStarted({
    taskId,
    sceneKey: 'map-one',
    createdAt: 'created',
  });
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 8, timestamp: 'chunk-time' });
  const chunk = makeBinaryPcd({ byte: 8 });
  const result = await h.pipeline.processBinaryFrame(meta, chunk);
  const previewPath = path.join(h.root, 'scene', 'map-one', 'preview', 'map-one.pcd');

  assert.equal(result.persistMode, 'mapping');
  assert.equal(fs.existsSync(previewPath), false);
  assert.deepEqual(
    await fs.promises.readFile(
      path.join(h.root, 'scene', 'map-one', 'preview', 'mapping-pointcloud', '8.pcd'),
    ),
    chunk,
  );
  const index = JSON.parse(
    await fs.promises.readFile(
      path.join(h.root, 'scene', 'map-one', 'preview', 'index.json'),
      'utf8',
    ),
  );
  assert.equal(index.taskId, taskId);
  assert.deepEqual(index.chunks, [
    { chunkIndex: 8, fileName: '8.pcd', timestamp: 'chunk-time' },
  ]);
  assert.equal(h.previewUpdates.at(-1).data.mappingTaskId, taskId);

  await h.pipeline.onMappingTaskFinished({ taskId, sceneKey: 'map-one' });
  assert.match((await fs.promises.readFile(previewPath, 'ascii')).toString(), /^POINTS 1$/m);
});

test('buildMappingSnapshot merges in-progress chunks without writing preview pcd', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'SN-S', ip: '1.2.3.9', port: 9000 };
  const taskId = 'TASK_MAPPING_SNAP';
  h.mappingTasks.set(taskId, { taskId, mapName: 'Map-Snap' });
  await h.pipeline.onMappingTaskStarted({
    taskId,
    sceneKey: 'map-snap',
    createdAt: 'created',
  });
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 0 });
  await h.pipeline.processBinaryFrame(meta, makeBinaryPcd({ byte: 1, points: 2 }));
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 1 });
  await h.pipeline.processBinaryFrame(meta, makeBinaryPcd({ byte: 2, points: 3 }));

  const previewPath = path.join(h.root, 'scene', 'map-snap', 'preview', 'map-snap.pcd');
  assert.equal(fs.existsSync(previewPath), false);

  const snapshot = await h.pipeline.buildMappingSnapshot(taskId);
  assert.equal(snapshot.chunkCount, 2);
  assert.ok(snapshot.buffer);
  assert.match(snapshot.buffer.toString('ascii'), /^POINTS 5$/m);
  assert.equal(fs.existsSync(previewPath), false);

  assert.equal(await h.pipeline.buildMappingSnapshot('TASK_MAPPING_MISSING'), null);
});

test('forwards pointcloud without a task or persistence target', async (t) => {
  const h = await createHarness(t);
  const client = fakeClient();
  h.clients.add(client);
  h.pipeline.addClient(client);
  const meta = { serialNumber: 'SN-F', ip: '1.2.3.8', port: 9000 };
  h.pipeline.queueMetadata(meta, { chunkIndex: 0 });

  const result = await h.pipeline.processBinaryFrame(meta, Buffer.from('raw'));

  assert.equal(result.persistMode, null);
  assert.equal(result.forwardCount, 1);
  assert.equal(JSON.parse(client.sent[0]).data.taskId, null);
  assert.deepEqual(client.sent[1], Buffer.from('raw'));
});

test('schema changes reset merged state and non-binary chunks overwrite as raw fallback', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'SN-S', ip: '1.2.3.9', port: 9000 };
  const taskId = 'TASK_INSPECT_SCHEMA';
  h.inspectMeta.set(`SN-S::${taskId}`, { sceneKey: 'schema', taskId });
  const finish = () =>
    h.pipeline.onInspectTaskFinished({ uavKey: 'SN-S', taskId, sceneKey: 'schema' });
  const send = async (buffer) => {
    h.pipeline.queueMetadata(meta, { taskId });
    await h.pipeline.processBinaryFrame(meta, buffer);
    await finish();
  };
  await send(makeBinaryPcd({ byte: 1 }));
  await send(makeBinaryPcd({ fields: ['x', 'y', 'z', 'intensity'], byte: 2 }));
  const outputPath = path.join(
    h.root,
    'scene',
    'schema',
    'inspect-result',
    taskId,
    '点云.pcd',
  );
  assert.match((await fs.promises.readFile(outputPath, 'ascii')).toString(), /^POINTS 1$/m);
  assert.ok(h.warnings.some((entry) => entry.fields.error === 'pcd_schema_changed'));

  await send(Buffer.from('raw-fallback'));
  assert.deepEqual(await fs.promises.readFile(outputPath), Buffer.from('raw-fallback'));
  await send(makeBinaryPcd({ byte: 3 }));
  assert.match((await fs.promises.readFile(outputPath, 'ascii')).toString(), /^POINTS 1$/m);
});

test('UAV removal and reset clear owned state', async (t) => {
  const h = await createHarness(t);
  const meta = { serialNumber: 'SN-R', ip: '1.2.3.10', port: 9000 };
  const client = fakeClient();
  h.pipeline.addClient(client);
  h.pipeline.queueMetadata(meta, {});
  h.pipeline.onUavRemoved('SN-R');
  assert.equal(h.pipeline.getStateSnapshot().pendingFrames, 0);
  assert.equal(h.pipeline.getStateSnapshot().clientSubscriptions, 1);
  h.pipeline.reset();
  assert.deepEqual(h.pipeline.getStateSnapshot(), {
    pendingUavs: 0,
    pendingFrames: 0,
    mappingWrites: 0,
    inspectWrites: 0,
    clientSubscriptions: 0,
  });
});

test('subscription filtering supports default-all, exact, wildcard, unsubscribe, and clear ACKs', async (t) => {
  const h = await createHarness(t);
  const client = fakeClient();
  h.pipeline.addClient(client);
  assert.equal(h.pipeline.shouldForward(client, 'SN-A', 'TASK-1'), true);

  assert.equal(
    h.pipeline.handleClientMessage(client, {
      type: 'subscribe_pointcloud',
      data: { serialNumber: 'sn-a', taskId: 'TASK-1' },
    }),
    true,
  );
  assert.equal(h.pipeline.shouldForward(client, 'SN-A', 'TASK-1'), true);
  assert.equal(h.pipeline.shouldForward(client, 'SN-A', 'TASK-2'), false);
  assert.deepEqual(JSON.parse(client.sent.at(-1)), {
    type: 'subscribe_pointcloud_ack',
    ok: true,
    data: { key: 'SN-A::TASK-1' },
  });

  h.pipeline.handleClientMessage(client, {
    type: 'subscribe_pointcloud',
    data: { serialNumber: 'SN-B' },
  });
  assert.equal(h.pipeline.shouldForward(client, 'SN-B', 'anything'), true);
  h.pipeline.handleClientMessage(client, {
    type: 'clear_pointcloud_subscriptions',
  });
  h.pipeline.handleClientMessage(client, {
    type: 'subscribe_pointcloud',
    data: { serialNumber: 'SN-C', taskId: '__none__' },
  });
  assert.deepEqual(JSON.parse(client.sent.at(-1)), {
    type: 'subscribe_pointcloud_ack',
    ok: true,
    data: { key: 'SN-C::*' },
  });
  assert.equal(h.pipeline.shouldForward(client, 'SN-C', 'TASK-9'), true);
  h.pipeline.handleClientMessage(client, {
    type: 'unsubscribe_pointcloud',
    data: { serialNumber: 'SN-A', taskId: 'TASK-1' },
  });
  assert.equal(h.pipeline.shouldForward(client, 'SN-A', 'TASK-1'), false);
  h.pipeline.handleClientMessage(client, { type: 'clear_pointcloud_subscriptions' });
  assert.equal(h.pipeline.shouldForward(client, 'SN-A', 'TASK-2'), true);
  assert.deepEqual(JSON.parse(client.sent.at(-1)), {
    type: 'clear_pointcloud_subscriptions_ack',
    ok: true,
  });
});

test('forwards each chunk before persistence completes', async (t) => {
  let releaseWrite;
  const writeGate = new Promise((resolve) => {
    releaseWrite = resolve;
  });
  let writeStartedResolve;
  const writeStarted = new Promise((resolve) => {
    writeStartedResolve = resolve;
  });
  const h = await createHarness(t, {
    fsp: {
      ...fs.promises,
      writeFile: async (...args) => {
        writeStartedResolve();
        await writeGate;
        return fs.promises.writeFile(...args);
      },
    },
  });
  const client = fakeClient();
  h.clients.add(client);
  h.pipeline.addClient(client);
  const meta = { serialNumber: 'SN-G', ip: '1.2.3.11', port: 9000 };
  const taskId = 'TASK_INSPECT_GATE';
  h.inspectMeta.set(`SN-G::${taskId}`, { sceneKey: 'gated', taskId });
  h.pipeline.queueMetadata(meta, { taskId, chunkIndex: 0 });

  const pending = h.pipeline.processBinaryFrame(meta, makeBinaryPcd({ byte: 9 }));
  await writeStarted;
  assert.equal(client.sent.length, 2);
  assert.equal(JSON.parse(client.sent[0]).type, 'pointcloud_chunk_binary_metadata');
  releaseWrite();
  const result = await pending;
  assert.equal(result.forwardCount, 1);
  assert.equal(result.persistMode, 'inspect');
});
