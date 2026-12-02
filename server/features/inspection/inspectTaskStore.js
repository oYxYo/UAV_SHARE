/**
 * 巡检任务统一索引：任务履历 + 结果对账。
 * 目录：server/data/inspect-tasks/
 * 文件按 uavKey（= 硬件序列号 SN）分桶。
 *
 * 记录来源：
 * - POST /uav/inspect 下发任务：Server 生成 TASK_INSPECT_* 并创建 task 记录
 * - UAV -> Server inspect_result：更新 task 的 resultProcess / status
 */
const fs = require('fs');
const path = require('path');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir } = require('../../runtimePaths');
const { isInFlightTaskStatus } = require('../task/taskStatus');
const DATA_DIR = path.join(runtimeDir, 'data', 'inspect-tasks');

/** @type {Map<string, Map<string, any>>} key-> (inspectTaskId -> latestRecord) */
const byUavKey = new Map();

/** @param {string} serialNumber uavKey 语义为 SN（PP-MMMM-YYMM-NNNNNN-C） */
function uavKey(serialNumber) {
  return String(serialNumber || '').trim();
}

function uavKeyToFilename(key) {
  return Buffer.from(key, 'utf8').toString('base64url') + '.jsonl';
}

function filenameToUavKey(filename) {
  if (!filename.endsWith('.jsonl')) return null;
  try {
    return Buffer.from(filename.slice(0, -'.jsonl'.length), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function appendLine(key, lineObj) {
  try {
    ensureDataDir();
    const line = JSON.stringify({ ...lineObj, serverReceivedAt: new Date().toISOString() });
    fs.appendFileSync(path.join(DATA_DIR, uavKeyToFilename(key)), line + '\n', 'utf8');
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: key,
        route: 'INSPECT_TASK_APPEND',
        error: e && e.message ? e.message : 'inspect_task_append_failed',
      }),
      'inspectTaskStore: append failed',
    );
  }
}

function statusFromProcess(process) {
  if (process === 'success') return 'succeeded';
  if (process === 'failed') return 'failed';
  if (process === 'cancelled') return 'cancelled';
  return null;
}

/** 将磁盘行合并进内存记录（避免 inspect_result 瘦行覆盖掉 scene_name 等字段） */
function mergeTaskRecord(prev, raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const tid = typeof o.inspectTaskId === 'string' ? o.inspectTaskId : '';
  if (!tid) return null;

  const process = typeof o.resultProcess === 'string' ? o.resultProcess : null;
  const resultTimestamp =
    (typeof o.resultTimestamp === 'string' && o.resultTimestamp) ||
    (prev && prev.resultTimestamp) ||
    null;

  const next = {
    ...(prev || {}),
    ...o,
    inspectTaskId: tid,
  };
  if (process) {
    const status = statusFromProcess(process);
    if (status) {
      next.resultProcess = process;
      next.status = status;
    }
  }
  if (resultTimestamp) next.resultTimestamp = resultTimestamp;
  return next;
}

function ensureInner(key) {
  let inner = byUavKey.get(key);
  if (!inner) {
    inner = new Map();
    byUavKey.set(key, inner);
  }
  return inner;
}

/**
 * 启动时从磁盘重放：按 inspectTaskId 合并保留最新完整记录。
 */
function rehydrateInspectTaskStoreFromDisk() {
  if (fs.existsSync(DATA_DIR)) {
    let files;
    try {
      files = fs.readdirSync(DATA_DIR);
    } catch (e) {
      logger.error(
        baseLogFields({
          route: 'INSPECT_TASK_REHYDRATE',
          error: e && e.message ? e.message : 'inspect_task_readdir_failed',
        }),
        'inspectTaskStore: readdir failed',
      );
      files = [];
    }
    for (const name of files) {
      if (!name.endsWith('.jsonl')) continue;
      const key = filenameToUavKey(name);
      if (!key) continue;
      const fp = path.join(DATA_DIR, name);
      let text;
      try {
        text = fs.readFileSync(fp, 'utf8');
      } catch (e) {
        logger.error(
          baseLogFields({
            route: 'INSPECT_TASK_REHYDRATE',
            error: e && e.message ? e.message : 'inspect_task_read_failed',
            file: fp,
          }),
          'inspectTaskStore: read failed',
        );
        continue;
      }
      const inner = new Map();
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const o = JSON.parse(trimmed);
          const prev = inner.get(typeof o.inspectTaskId === 'string' ? o.inspectTaskId : '');
          const merged = mergeTaskRecord(prev, o);
          if (merged) inner.set(merged.inspectTaskId, merged);
        } catch {
          // skip bad line
        }
      }
      if (inner.size > 0) byUavKey.set(key, inner);
    }
  }
}

/**
 * 记录/更新任务（来自 POST /uav/inspect）
 */
function recordInspectTask(key, task) {
  if (!key || !task) return;
  const tid = typeof task.inspectTaskId === 'string' ? task.inspectTaskId : '';
  if (!tid) return;
  const inner = ensureInner(key);
  const prev = inner.get(tid) || {};
  const next = {
    ...prev,
    inspectTaskId: tid,
    title: typeof task.title === 'string' ? task.title : prev.title || null,
    scene_name: typeof task.scene_name === 'string' ? task.scene_name : prev.scene_name || null,
    route_name: typeof task.route_name === 'string' ? task.route_name : prev.route_name || null,
    exec_time: typeof task.exec_time === 'string' ? task.exec_time : prev.exec_time || null,
    status: typeof task.status === 'string' ? task.status : prev.status || 'sent',
    createdAt: typeof task.createdAt === 'string' ? task.createdAt : prev.createdAt || new Date().toISOString(),
  };
  inner.set(tid, next);
  appendLine(key, { type: 'inspect_task', key, ...next });
}

/** 更新任务结果（来自 inspect_result） */
function updateInspectTaskResult(key, inspectTaskId, process, timestamp) {
  if (!key || !inspectTaskId || !process) return;
  const status = statusFromProcess(process);
  if (!status) return;
  const inner = ensureInner(key);
  const prev = inner.get(inspectTaskId) || {};
  const next = {
    ...prev,
    inspectTaskId,
    status,
    resultProcess: process,
    resultTimestamp: typeof timestamp === 'string' ? timestamp : prev.resultTimestamp || null,
  };
  inner.set(inspectTaskId, next);
  appendLine(key, { type: 'inspect_result', key, ...next });
}

/**
 * 列出某 UAV 的任务（按 createdAt 近似倒序；缺省限制 200）
 */
function listInspectTasks(key, limit) {
  const inner = byUavKey.get(key);
  if (!inner) return [];
  const arr = Array.from(inner.values());
  arr.sort((a, b) => {
    const ta = Date.parse(a.createdAt || '') || 0;
    const tb = Date.parse(b.createdAt || '') || 0;
    return tb - ta;
  });
  const n = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.trunc(limit))) : 200;
  return arr.slice(0, n);
}

/**
 * 返回某 UAV 最近创建且仍处于 running 的巡检 taskId。
 */
function getLatestRunningInspectTaskId(key) {
  const inner = byUavKey.get(key);
  if (!inner || inner.size === 0) return null;
  const runningStatuses = new Set(['sent', 'acknowledged', 'active', 'ending']);
  let latestTaskId = null;
  let latestTs = 0;
  for (const item of inner.values()) {
    if (!item || !runningStatuses.has(item.status) || typeof item.inspectTaskId !== 'string') continue;
    const ts = Date.parse(item.createdAt || '') || 0;
    if (latestTaskId === null || ts >= latestTs) {
      latestTaskId = item.inspectTaskId;
      latestTs = ts;
    }
  }
  return latestTaskId;
}

function rewriteTaskJsonl(key, inner) {
  ensureDataDir();
  const fp = path.join(DATA_DIR, uavKeyToFilename(key));
  if (!inner || inner.size === 0) {
    byUavKey.delete(key);
    try {
      fs.unlinkSync(fp);
    } catch (e) {
      if (!e || e.code !== 'ENOENT') {
        logger.error(
          baseLogFields({
            uavKey: key,
            route: 'INSPECT_TASK_REWRITE',
            error: e && e.message ? e.message : 'inspect_task_unlink_failed',
          }),
          'inspectTaskStore: unlink failed',
        );
      }
    }
    return;
  }
  const lines = [];
  for (const rec of inner.values()) {
    lines.push(
      JSON.stringify({
        type: 'inspect_task',
        key,
        ...rec,
        serverReceivedAt: new Date().toISOString(),
      }),
    );
  }
  try {
    fs.writeFileSync(fp, `${lines.join('\n')}\n`, 'utf8');
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: key,
        route: 'INSPECT_TASK_REWRITE',
        error: e && e.message ? e.message : 'inspect_task_rewrite_failed',
      }),
      'inspectTaskStore: rewrite failed',
    );
  }
}

/**
 * 删除绑定到某场景的任务历史（按 scene_name 规范化后与 sceneKey 匹配）。
 * 同步重写受影响 UAV 的 JSONL，避免重启后幽灵条目回潮。
 * @param {string} sceneKey
 * @param {(raw: string) => string} sanitizeSceneKey
 * @returns {{ removed: number, taskIds: string[] }}
 */
function removeInspectTasksForSceneKey(sceneKey, sanitizeSceneKey) {
  const key = typeof sanitizeSceneKey === 'function' ? sanitizeSceneKey(sceneKey) : String(sceneKey || '');
  if (!key) return { removed: 0, taskIds: [] };

  const taskIds = [];
  let removed = 0;

  for (const [uav, inner] of byUavKey.entries()) {
    let changed = false;
    for (const [tid, rec] of Array.from(inner.entries())) {
      const sceneName = rec && typeof rec.scene_name === 'string' ? rec.scene_name : '';
      if (!sceneName) continue;
      const matched =
        typeof sanitizeSceneKey === 'function'
          ? sanitizeSceneKey(sceneName) === key
          : String(sceneName).toLowerCase() === key;
      if (!matched) continue;
      inner.delete(tid);
      taskIds.push(tid);
      removed += 1;
      changed = true;
    }
    if (changed) rewriteTaskJsonl(uav, inner);
  }

  return { removed, taskIds };
}

/**
 * 删除某架 UAV 的全部巡检任务索引（不碰 scene/ 目录）。
 * @param {string} key `${ip}:${port}`
 * @returns {{ removed: number, taskIds: string[] }}
 */
function removeInspectTasksForUavKey(key) {
  const uav = String(key || '').trim();
  if (!uav) return { removed: 0, taskIds: [] };
  const inner = byUavKey.get(uav);
  if (!inner) return { removed: 0, taskIds: [] };
  const taskIds = Array.from(inner.keys());
  const removed = taskIds.length;
  byUavKey.delete(uav);
  rewriteTaskJsonl(uav, new Map());
  return { removed, taskIds };
}

/**
 * 按 taskId 列表移除巡检任务索引（跨 UAV）。
 * @param {string[]|Set<string>} taskIds
 * @returns {{ removed: number }}
 */
function removeInspectTasksByIds(taskIds) {
  const idSet = new Set(
    (Array.isArray(taskIds) ? taskIds : Array.from(taskIds || [])).filter(
      (id) => typeof id === 'string' && id,
    ),
  );
  if (idSet.size === 0) return { removed: 0 };

  let removed = 0;
  for (const [uav, inner] of byUavKey.entries()) {
    let changed = false;
    for (const id of idSet) {
      if (inner.delete(id)) {
        removed += 1;
        changed = true;
      }
    }
    if (changed) rewriteTaskJsonl(uav, inner);
  }
  return { removed };
}

function normalizeRouteFileBase(name) {
  return path.basename(String(name || '').replace(/\\/g, '/')).trim();
}

function routeNameMatchesAsset(taskRouteName, asset) {
  if (!asset || asset.kind !== 'route') return false;
  const base = normalizeRouteFileBase(taskRouteName);
  if (!base) return false;
  const assetName = String(asset.name || '');
  const storedBase = normalizeRouteFileBase(asset.storedName || '');
  const nameBase = normalizeRouteFileBase(assetName);
  return assetName === base || nameBase === base || storedBase === base;
}

/**
 * 查找仍引用该资源库航线文件名的未完成巡检任务（sent/acknowledged/active/ending）。
 * @param {{ kind?: string, name?: string, storedName?: string }} asset
 * @returns {Array<{ inspectTaskId: string, uavKey: string, status: string, route_name: string|null, scene_name: string|null }>}
 */
function findInFlightInspectTasksForRouteAsset(asset) {
  if (!asset || asset.kind !== 'route') return [];
  const hits = [];
  for (const [uavKeyValue, inner] of byUavKey.entries()) {
    for (const rec of inner.values()) {
      if (!rec || !isInFlightTaskStatus(rec.status)) continue;
      if (!routeNameMatchesAsset(rec.route_name, asset)) continue;
      hits.push({
        inspectTaskId: rec.inspectTaskId,
        uavKey: uavKeyValue,
        status: rec.status,
        route_name: typeof rec.route_name === 'string' ? rec.route_name : null,
        scene_name: typeof rec.scene_name === 'string' ? rec.scene_name : null,
      });
    }
  }
  return hits;
}

module.exports = {
  uavKey,
  rehydrateInspectTaskStoreFromDisk,
  recordInspectTask,
  updateInspectTaskResult,
  listInspectTasks,
  getLatestRunningInspectTaskId,
  removeInspectTasksForSceneKey,
  removeInspectTasksForUavKey,
  removeInspectTasksByIds,
  findInFlightInspectTasksForRouteAsset,
};
