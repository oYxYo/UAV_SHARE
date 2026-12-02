const WebSocket = require('ws');
const { recordFlightLogEvent } = require('../flight-log/flightLogStore');
const { FLIGHT_LOG_EVENT_TYPES, MAJOR_ONLY_ROBOT_STATE_FIELDS } = require('../flight-log/flightLogEventSchema');
const { updateInspectTaskResult, uavKey: inspectUavKey } = require('../inspection/inspectTaskStore');
const { isResultProcess } = require('../task/taskStatus');
const { normalizeSerialNumber } = require('./uavSerial');

const lastMajorByUavKey = new Map();

function pickMajorOnlyRobotState(d) {
  const out = {};
  for (const k of MAJOR_ONLY_ROBOT_STATE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(d, k)) out[k] = d[k];
    else if (k === 'low_battery_mode' || k === 'light_intensity') out[k] = undefined;
  }
  return out;
}

function isMajorOnlyChanged(prev, next) {
  if (!prev || !next) return true;
  for (const k of MAJOR_ONLY_ROBOT_STATE_FIELDS) {
    if (prev[k] !== next[k]) return true;
  }
  return false;
}

function resolveMetaUavKey(meta) {
  const sn = normalizeSerialNumber(meta && meta.serialNumber);
  return sn || '';
}

/**
 * 转发给前端的数据：身份以 serialNumber 为准（来自连接 meta）。
 * ip/port 仅作为当前连接端点信息附带，不再用于覆盖机载自报身份。
 */
function enrichClientUavData(meta, data) {
  const snKey = resolveMetaUavKey(meta);
  const base = data && typeof data === 'object' ? data : {};
  return {
    ...base,
    serialNumber: snKey || normalizeSerialNumber(base.serialNumber) || meta.serialNumber || null,
    // 当前可达端点（登记地址），供展示 / RTSP / 兼容；认机请用 serialNumber
    ip: meta.ip != null ? String(meta.ip) : base.ip,
    port: meta.port != null ? String(meta.port) : base.port != null ? String(base.port) : undefined,
  };
}

/**
 * 绑定 UAV WebSocket 的消息监听，用于转发 robot_state / robot_position / inspect_result 到前端，
 * 以及把其余业务消息交给上层（如 pointcloud_chunk_binary / device_info）。
 * @param {WebSocket} uavSocket - 与具体 UAV 的 WebSocket 连接
 * @param {{ ip: string, port: string, id?: string, serialNumber?: string }} meta - UAV 元信息（uavKey=SN）
 * @param {(payload: any) => void} broadcastToClients - 向所有前端客户端广播的方法
 * @param {(meta: any, msg: any) => void} [onExtraMessage] - 处理除已内建转发之外的消息
 */
function attachUavMessageHandlers(uavSocket, meta, broadcastToClients, onExtraMessage) {
  if (!uavSocket || uavSocket.readyState === WebSocket.CLOSED) return;

  uavSocket.on('message', (data) => {
    let text;
    if (typeof data === 'string') {
      text = data;
    } else {
      try {
        text = data.toString();
      } catch (e) {
        return;
      }
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    // device_info：连接后身份上报，交由上层校验 SN
    if (msg.type === 'device_info') {
      if (typeof onExtraMessage === 'function') {
        onExtraMessage(meta, msg);
      }
      return;
    }

    const snKey = resolveMetaUavKey(meta);

    // robot_state：无人机整体状态
    if (msg.type === 'robot_state' && msg.data) {
      const payload = {
        type: 'robot_state',
        data: enrichClientUavData(meta, msg.data),
      };

      // major_only diff -> 写入飞行日志（不在此处广播，交由后续 flight_log_event 统一策略）
      try {
        if (snKey) {
          const major = pickMajorOnlyRobotState(payload.data);
          const prev = lastMajorByUavKey.get(snKey) || null;
          if (isMajorOnlyChanged(prev, major)) {
            const ev = recordFlightLogEvent({
              uavKey: snKey,
              type: FLIGHT_LOG_EVENT_TYPES.uav_state_change,
              ts: typeof payload.data.timestamp === 'string' ? payload.data.timestamp : new Date().toISOString(),
              payload: { old: prev, next: major },
            });
            if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
            lastMajorByUavKey.set(snKey, major);
          }
        }
      } catch {
        // ignore flight-log write errors
      }

      broadcastToClients(payload);
      if (typeof onExtraMessage === 'function') {
        onExtraMessage(meta, payload);
      }
      return;
    }

    // robot_position：无人机位姿
    if (msg.type === 'robot_position' && msg.data) {
      const payload = {
        type: 'robot_position',
        data: enrichClientUavData(meta, msg.data),
      };
      broadcastToClients(payload);
      return;
    }

    // 巡检结束结果：转发给前端，用于更新任务卡片状态
    if (msg.type === 'inspect_result' && msg.data) {
      const d = msg.data;
      const tid = typeof d.taskId === 'string' ? d.taskId : '';
      const proc = typeof d.process === 'string' ? d.process : '';
      if (tid && isResultProcess(proc) && snKey) {
        updateInspectTaskResult(inspectUavKey(snKey), tid, proc, d.timestamp);
      }

      try {
        if (snKey && tid && isResultProcess(proc)) {
          const ev = recordFlightLogEvent({
            uavKey: snKey,
            type: FLIGHT_LOG_EVENT_TYPES.inspect_result,
            taskId: tid,
            ts: typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString(),
            payload: { process: proc, inspectTaskId: tid },
          });
          if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
        }
      } catch {
        // ignore
      }

      const payload = {
        type: 'inspect_result',
        data: enrichClientUavData(meta, msg.data),
      };
      broadcastToClients(payload);
      // 允许上层在巡检结束时做额外收尾（例如停止任务级视频录制）
      if (typeof onExtraMessage === 'function') {
        onExtraMessage(meta, msg);
      }
      return;
    }

    // 建图结束结果：转发给前端，并写飞行日志
    if (msg.type === 'mapping_result' && msg.data) {
      const d = msg.data;
      const tid = typeof d.taskId === 'string' ? d.taskId : '';
      const proc = typeof d.process === 'string' ? d.process : '';
      try {
        if (snKey && tid && isResultProcess(proc)) {
          const ev = recordFlightLogEvent({
            uavKey: snKey,
            type: FLIGHT_LOG_EVENT_TYPES.mapping_result,
            taskId: tid,
            ts: typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString(),
            payload: { process: proc, mappingTaskId: tid },
          });
          if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
        }
      } catch {
        // ignore
      }

      const payload = {
        type: 'mapping_result',
        data: enrichClientUavData(meta, msg.data),
      };
      broadcastToClients(payload);
      if (typeof onExtraMessage === 'function') {
        onExtraMessage(meta, msg);
      }
      return;
    }

    // 其余消息交给上层（例如 pointcloud_chunk_binary 等）
    if (typeof onExtraMessage === 'function') {
      onExtraMessage(meta, msg);
    }
  });
}

module.exports = {
  attachUavMessageHandlers,
  enrichClientUavData,
};
