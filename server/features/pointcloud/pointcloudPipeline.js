'use strict';

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { mergePcdChunkBuffers } = require('./pcdBinaryMerge');
const sceneStorage = require('../scene/sceneStorage');

function createPointcloudPipeline(deps = {}) {
  const fsp = deps.fsp || fs.promises;
  const logger = deps.logger || { debug() {}, warn() {}, error() {} };
  const baseLogFields = deps.baseLogFields || ((fields) => fields);
  const normalizeSerialNumber = deps.normalizeSerialNumber || ((value) => String(value || '').trim());
  const getUavKey =
    deps.getUavKey ||
    ((meta) => normalizeSerialNumber(meta && meta.serialNumber) || String(meta?.serialNumber || '').trim());
  const resolveTaskId = deps.resolveTaskId || ((_key, explicitTaskId) => explicitTaskId || null);
  const getMappingTask = deps.getMappingTask || (() => null);
  const updatePointcloudStats = deps.updatePointcloudStats || (() => null);
  const getInspectTaskSceneMeta = deps.getInspectTaskSceneMeta || (() => null);
  const deleteInspectTaskSceneMeta = deps.deleteInspectTaskSceneMeta || (() => {});
  const getClients = deps.getClients || (() => []);
  const resolveClientUavKey =
    deps.resolveClientUavKey ||
    ((data) => normalizeSerialNumber(data && data.serialNumber));
  const now = deps.now || (() => new Date().toISOString());
  const openState = deps.webSocketOpenState ?? WebSocket.OPEN;
  const storage = { ...sceneStorage, ...(deps.sceneStorage || {}) };

  const pendingPCDBinary = new Map();
  const mappingWriteQueue = new Map();
  const inspectWriteQueue = new Map();
  const inspectFinalized = new Set();
  const clientPointcloudSubs = new Map();

  function inspectMergeKey(uavKey, taskId) {
    return `${String(uavKey)}::${String(taskId)}`;
  }

  function inspectChunkDir(sceneKey, taskId) {
    if (typeof storage.sceneInspectPointcloudDir === 'function') {
      return storage.sceneInspectPointcloudDir(sceneKey, taskId);
    }
    return path.join(storage.sceneInspectTaskDir(sceneKey, taskId), 'pointcloud-chunks');
  }

  function inspectChunkIndexPath(sceneKey, taskId) {
    if (typeof storage.sceneInspectPointcloudIndexPath === 'function') {
      return storage.sceneInspectPointcloudIndexPath(sceneKey, taskId);
    }
    return path.join(inspectChunkDir(sceneKey, taskId), 'index.json');
  }

  function debug(extra, message) {
    logger.debug(baseLogFields({ route: 'POINTCLOUD', ...extra }), message);
  }

  function warn(extra, message) {
    logger.warn(baseLogFields({ route: 'POINTCLOUD', ...extra }), message);
  }

  function enqueue(queueMap, key, worker) {
    const previous = queueMap.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(worker);
    queueMap.set(key, next);
    return next.finally(() => {
      if (queueMap.get(key) === next) queueMap.delete(key);
    });
  }

  async function atomicWriteJson(filePath, value) {
    const tempPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await fsp.writeFile(tempPath, JSON.stringify(value, null, 2), 'utf8');
    await fsp.rename(tempPath, filePath);
  }

  async function readChunkIndex(indexPath) {
    try {
      const indexData = JSON.parse(await fsp.readFile(indexPath, 'utf8'));
      if (!indexData || typeof indexData !== 'object') return { chunks: [] };
      if (!Array.isArray(indexData.chunks)) indexData.chunks = [];
      return indexData;
    } catch {
      return { chunks: [] };
    }
  }

  async function clearPcdFiles(dirPath) {
    const names = await fsp.readdir(dirPath).catch(() => []);
    await Promise.all(
      names
        .filter((name) => String(name).toLowerCase().endsWith('.pcd') || String(name) === 'index.json')
        .map((name) => fsp.unlink(path.join(dirPath, name)).catch(() => {})),
    );
  }

  function safeChunkFileName(fileName) {
    const base = path.basename(String(fileName || ''));
    return /^\d+\.pcd$/i.test(base) ? base : null;
  }

  async function readChunkBuffers(indexPath, chunkDir, { taskId, uavKey, logLabel } = {}) {
    const indexData = await readChunkIndex(indexPath);
    const buffers = [];
    for (const record of indexData.chunks) {
      const fileName = safeChunkFileName(record && record.fileName);
      if (!fileName) continue;
      try {
        buffers.push(await fsp.readFile(path.join(chunkDir, fileName)));
      } catch {
        warn(
          { uavKey, taskId, error: 'missing_pcd_chunk', fileName },
          `Missing ${logLabel || 'pointcloud'} chunk file ${fileName}`,
        );
      }
    }
    return { buffers, chunkCount: Array.isArray(indexData.chunks) ? indexData.chunks.length : 0 };
  }

  async function persistRawChunk({
    writeQueueMap,
    queueKey,
    chunkDir,
    indexPath,
    metadata,
    buffer,
    extraIndexFields = {},
  }) {
    return enqueue(writeQueueMap, queueKey, async () => {
      await storage.ensureDir(chunkDir);
      const indexData = await readChunkIndex(indexPath);
      const effectiveChunkIndex =
        typeof metadata.chunkIndex === 'number' ? metadata.chunkIndex : indexData.chunks.length;
      const fileName = `${effectiveChunkIndex}.pcd`;
      const chunkPath = path.join(chunkDir, fileName);
      await fsp.writeFile(chunkPath, buffer);
      indexData.chunks.push({
        chunkIndex: effectiveChunkIndex,
        fileName,
        timestamp: typeof metadata.timestamp === 'string' ? metadata.timestamp : now(),
      });
      await atomicWriteJson(indexPath, { ...indexData, ...extraIndexFields });
      return { path: chunkPath, chunkIndex: effectiveChunkIndex };
    });
  }

  async function mergeChunkDirToPcd({
    writeQueueMap,
    queueKey,
    chunkDir,
    indexPath,
    outputPath,
    taskId,
    uavKey,
    logLabel,
  }) {
    return enqueue(writeQueueMap, queueKey, async () => {
      const { buffers } = await readChunkBuffers(indexPath, chunkDir, { taskId, uavKey, logLabel });
      const merged = mergePcdChunkBuffers(buffers);
      if (merged.schemaReset) {
        logger.warn(
          baseLogFields({
            uavKey,
            taskId,
            route: 'POINTCLOUD_MERGE',
            status: 409,
            error: 'pcd_schema_changed',
          }),
          `PCD schema changed during ${logLabel}, reset merged pointcloud state`,
        );
      }
      if (merged.kind === 'empty' || !merged.buffer) return null;
      await storage.ensureDir(path.dirname(outputPath));
      await fsp.writeFile(outputPath, merged.buffer);
      return outputPath;
    });
  }

  function queueMetadata(meta, data = {}) {
    const uavKey = getUavKey(meta);
    let queue = pendingPCDBinary.get(uavKey);
    if (!queue) {
      queue = [];
      pendingPCDBinary.set(uavKey, queue);
    }
    const explicitTaskId = typeof data.taskId === 'string' && data.taskId ? data.taskId : null;
    const taskId = resolveTaskId(uavKey, explicitTaskId);
    queue.push({ ...data, taskId });
    debug(
      {
        uavKey,
        taskId,
        status: 100,
        chunkIndex: typeof data.chunkIndex === 'number' ? data.chunkIndex : null,
        queueDepth: queue.length,
        explicitTaskId,
      },
      'Queued pointcloud_chunk_binary metadata, awaiting binary PCD frame',
    );
    return { taskId, queueDepth: queue.length };
  }

  async function persistInspect(meta, metadata, buffer) {
    const taskId = String(metadata.taskId);
    const uavKey = getUavKey(meta);
    const sceneMeta = getInspectTaskSceneMeta(uavKey, taskId);
    if (!sceneMeta || !sceneMeta.sceneKey) return null;
    const queueKey = inspectMergeKey(uavKey, taskId);
    const persisted = await persistRawChunk({
      writeQueueMap: inspectWriteQueue,
      queueKey,
      chunkDir: inspectChunkDir(sceneMeta.sceneKey, taskId),
      indexPath: inspectChunkIndexPath(sceneMeta.sceneKey, taskId),
      metadata,
      buffer,
      extraIndexFields: { taskId },
    });
    if (persisted && inspectFinalized.has(queueKey)) {
      await mergeChunkDirToPcd({
        writeQueueMap: inspectWriteQueue,
        queueKey,
        chunkDir: inspectChunkDir(sceneMeta.sceneKey, taskId),
        indexPath: inspectChunkIndexPath(sceneMeta.sceneKey, taskId),
        outputPath: path.join(storage.sceneInspectTaskDir(sceneMeta.sceneKey, taskId), '点云.pcd'),
        taskId,
        uavKey,
        logLabel: 'inspect',
      });
    }
    return persisted;
  }

  async function persistMapping(meta, metadata, buffer) {
    const taskId = String(metadata.taskId);
    const task = getMappingTask(taskId);
    if (!task || !task.mapName) return null;
    const sceneKey = storage.sanitizeSceneKey(task.mapName);
    const persisted = await persistRawChunk({
      writeQueueMap: mappingWriteQueue,
      queueKey: sceneKey,
      chunkDir: storage.sceneMappingPointcloudDir(sceneKey),
      indexPath: storage.sceneMappingIndexPath(sceneKey),
      metadata,
      buffer,
      extraIndexFields: { taskId },
    });
    void storage.updatePreviewMetaFromMapping(sceneKey, { mappingTaskId: taskId }).catch(() => {});
    return persisted;
  }

  function shouldForward(client, serialNumber, taskId) {
    const subscriptions = clientPointcloudSubs.get(client);
    if (!subscriptions || subscriptions.size === 0) return true;
    const sn = normalizeSerialNumber(serialNumber) || String(serialNumber || '').trim();
    if (!sn) return false;
    const tid = typeof taskId === 'string' && taskId ? taskId : '';
    return subscriptions.has(`${sn}::${tid}`) || subscriptions.has(`${sn}::*`);
  }

  function forward(meta, metadata, buffer) {
    const serialNumber = getUavKey(meta);
    const payload = {
      type: 'pointcloud_chunk_binary_metadata',
      data: {
        ...metadata,
        serialNumber: serialNumber || metadata.serialNumber || null,
        ip: meta.ip,
        port: String(meta.port),
      },
    };
    let forwardCount = 0;
    for (const client of getClients()) {
      if (client.readyState !== openState) continue;
      if (!shouldForward(client, serialNumber, metadata.taskId)) continue;
      client.send(JSON.stringify(payload));
      client.send(buffer);
      forwardCount += 1;
    }
    return forwardCount;
  }

  async function processBinaryFrame(meta, buffer) {
    const uavKey = getUavKey(meta);
    const queue = pendingPCDBinary.get(uavKey);
    if (!queue || queue.length === 0) {
      warn(
        { uavKey, status: 409, error: 'orphan_binary_frame', byteLength: buffer.length },
        'Received binary frame without pending pointcloud metadata (ignored)',
      );
      return { ignored: true, reason: 'orphan_binary_frame', forwardCount: 0 };
    }
    const metadata = queue.shift();
    if (queue.length === 0) pendingPCDBinary.delete(uavKey);

    const forwardCount = forward(meta, metadata, buffer);

    let persistMode = null;
    let persistResult = null;
    if (metadata.taskId) {
      try {
        const taskId = String(metadata.taskId);
        if (taskId.startsWith('TASK_INSPECT_')) {
          persistResult = await persistInspect(meta, metadata, buffer);
          if (persistResult) persistMode = 'inspect';
        } else if (taskId.startsWith('TASK_MAPPING_')) {
          persistResult = await persistMapping(meta, metadata, buffer);
          if (persistResult) persistMode = 'mapping';
        }
        updatePointcloudStats(taskId, typeof metadata.timestamp === 'string' ? metadata.timestamp : now());
      } catch (error) {
        logger.error(
          baseLogFields({
            uavKey,
            taskId: metadata.taskId,
            route: 'POINTCLOUD_PERSIST',
            error: error && error.message ? error.message : 'persist_pointcloud_chunk_failed',
          }),
          'Failed to persist pointcloud chunk',
        );
      }
    }
    return { ignored: false, metadata, persistMode, persistResult, forwardCount };
  }

  function addClient(client) {
    clientPointcloudSubs.set(client, new Set());
  }

  function removeClient(client) {
    clientPointcloudSubs.delete(client);
  }

  function subscriptionAck(type, ok, extra = {}) {
    return { type: `${type}_ack`, ok, ...extra };
  }

  function updateSubscription(client, data, type) {
    const serialNumber = resolveClientUavKey(data);
    if (!serialNumber) {
      const ack = subscriptionAck(type, false, { error: 'missing_serial_number' });
      client.send(JSON.stringify(ack));
      return ack;
    }
    const taskIdRaw = typeof data.taskId === 'string' && data.taskId ? data.taskId : '*';
    const taskId = taskIdRaw === '__none__' ? '*' : taskIdRaw;
    const key = `${serialNumber}::${taskId}`;
    const subscriptions = clientPointcloudSubs.get(client);
    if (subscriptions) {
      if (type === 'subscribe_pointcloud') subscriptions.add(key);
      else subscriptions.delete(key);
    }
    const ack = subscriptionAck(type, true, { data: { key } });
    client.send(JSON.stringify(ack));
    return ack;
  }

  function subscribe(client, data = {}) {
    return updateSubscription(client, data, 'subscribe_pointcloud');
  }

  function unsubscribe(client, data = {}) {
    return updateSubscription(client, data, 'unsubscribe_pointcloud');
  }

  function clearSubscriptions(client) {
    const subscriptions = clientPointcloudSubs.get(client);
    if (subscriptions) subscriptions.clear();
    const ack = subscriptionAck('clear_pointcloud_subscriptions', true);
    client.send(JSON.stringify(ack));
    return ack;
  }

  function handleClientMessage(client, message) {
    const type = message && message.type;
    if (type === 'clear_pointcloud_subscriptions') {
      clearSubscriptions(client);
      return true;
    }
    if (type === 'subscribe_pointcloud') {
      subscribe(client, message.data && typeof message.data === 'object' ? message.data : {});
      return true;
    }
    if (type === 'unsubscribe_pointcloud') {
      unsubscribe(client, message.data && typeof message.data === 'object' ? message.data : {});
      return true;
    }
    return false;
  }

  async function onInspectTaskStarted({ uavKey, taskId, sceneKey }) {
    const key = inspectMergeKey(uavKey, taskId);
    inspectFinalized.delete(key);
    return enqueue(inspectWriteQueue, key, async () => {
      const taskDir = storage.sceneInspectTaskDir(sceneKey, taskId);
      const chunkDir = inspectChunkDir(sceneKey, taskId);
      await storage.ensureDir(taskDir);
      await storage.ensureDir(chunkDir);
      await fsp.unlink(path.join(taskDir, '点云.pcd')).catch(() => {});
      await clearPcdFiles(chunkDir);
      await atomicWriteJson(inspectChunkIndexPath(sceneKey, taskId), {
        taskId,
        chunks: [],
      });
    });
  }

  async function onInspectTaskFinished({ uavKey, taskId, sceneKey }) {
    if (!sceneKey || !taskId) return null;
    const queueKey = inspectMergeKey(uavKey, taskId);
    inspectFinalized.add(queueKey);
    return mergeChunkDirToPcd({
      writeQueueMap: inspectWriteQueue,
      queueKey,
      chunkDir: inspectChunkDir(sceneKey, taskId),
      indexPath: inspectChunkIndexPath(sceneKey, taskId),
      outputPath: path.join(storage.sceneInspectTaskDir(sceneKey, taskId), '点云.pcd'),
      taskId,
      uavKey,
      logLabel: 'inspect',
    });
  }

  async function onMappingTaskStarted({ taskId, sceneKey, createdAt }) {
    const key = storage.sanitizeSceneKey(sceneKey);
    return enqueue(mappingWriteQueue, key, async () => {
      const previewDir = storage.scenePreviewDir(key);
      const chunkDir = storage.sceneMappingPointcloudDir(key);
      await storage.ensureDir(storage.sceneDir(key));
      await storage.ensureDir(previewDir);
      await storage.ensureDir(chunkDir);
      await fsp.unlink(storage.scenePreviewPcdPath(key)).catch(() => {});
      await clearPcdFiles(chunkDir);
      await atomicWriteJson(storage.sceneMappingIndexPath(key), {
        taskId,
        chunks: [],
        createdAt: createdAt || now(),
      });
      await storage.updatePreviewMetaFromMapping(key, { mappingTaskId: taskId });
    });
  }

  async function onMappingTaskFinished({ taskId, sceneKey }) {
    if (!sceneKey) return null;
    const key = storage.sanitizeSceneKey(sceneKey);
    return mergeChunkDirToPcd({
      writeQueueMap: mappingWriteQueue,
      queueKey: key,
      chunkDir: storage.sceneMappingPointcloudDir(key),
      indexPath: storage.sceneMappingIndexPath(key),
      outputPath: storage.scenePreviewPcdPath(key),
      taskId,
      uavKey: null,
      logLabel: 'mapping',
    });
  }

  async function onSceneDeleted({ sceneKey, taskIds = [] }) {
    const key = storage.sanitizeSceneKey(sceneKey);
    const ids = new Set(taskIds.map(String));
    for (const taskId of ids) deleteInspectTaskSceneMeta({ sceneKey: key, taskId });
    const pending = [mappingWriteQueue.get(key)];
    for (const mergeKey of inspectWriteQueue.keys()) {
      const taskId = String(mergeKey).split('::').slice(1).join('::');
      if (!ids.has(taskId)) continue;
      pending.push(inspectWriteQueue.get(mergeKey));
    }
    await Promise.all(pending.filter(Boolean).map((operation) => operation.catch(() => {})));
  }

  async function onUavRemoved(uavKey) {
    const key = String(uavKey);
    pendingPCDBinary.delete(key);
    deleteInspectTaskSceneMeta({ uavKey: key });
    await Promise.all(
      Array.from(inspectWriteQueue.keys())
        .filter((mergeKey) => String(mergeKey).startsWith(`${key}::`))
        .map((mergeKey) => inspectWriteQueue.get(mergeKey))
        .filter(Boolean)
        .map((operation) => operation.catch(() => {})),
    );
  }

  function reset() {
    pendingPCDBinary.clear();
    mappingWriteQueue.clear();
    inspectWriteQueue.clear();
    inspectFinalized.clear();
    clientPointcloudSubs.clear();
  }

  function dispose() {
    reset();
  }

  async function buildMappingSnapshot(taskId) {
    const id = String(taskId || '');
    const task = getMappingTask(id);
    if (!task || !task.mapName) return null;
    const sceneKey = storage.sanitizeSceneKey(task.mapName);
    if (!sceneKey) return null;
    return enqueue(mappingWriteQueue, sceneKey, async () => {
      const { buffers, chunkCount } = await readChunkBuffers(
        storage.sceneMappingIndexPath(sceneKey),
        storage.sceneMappingPointcloudDir(sceneKey),
        { taskId: id, logLabel: 'mapping-snapshot' },
      );
      if (chunkCount === 0 || buffers.length === 0) {
        return { chunkCount, buffer: null };
      }
      const merged = mergePcdChunkBuffers(buffers);
      return { chunkCount, buffer: merged.buffer || null };
    });
  }

  async function simulateChunk(meta, { taskId, chunkIndex = 0, buffer }) {
    queueMetadata(meta, { taskId, chunkIndex });
    return processBinaryFrame(meta, buffer);
  }

  function getStateSnapshot() {
    return {
      pendingUavs: pendingPCDBinary.size,
      pendingFrames: Array.from(pendingPCDBinary.values()).reduce((sum, queue) => sum + queue.length, 0),
      mappingWrites: mappingWriteQueue.size,
      inspectWrites: inspectWriteQueue.size,
      clientSubscriptions: clientPointcloudSubs.size,
    };
  }

  return {
    queueMetadata,
    processBinaryFrame,
    shouldForward,
    addClient,
    removeClient,
    subscribe,
    unsubscribe,
    clearSubscriptions,
    handleClientMessage,
    onInspectTaskStarted,
    onInspectTaskFinished,
    onMappingTaskStarted,
    onMappingTaskFinished,
    onSceneDeleted,
    onUavRemoved,
    buildMappingSnapshot,
    reset,
    dispose,
    simulateChunk,
    getStateSnapshot,
  };
}

module.exports = { createPointcloudPipeline };
