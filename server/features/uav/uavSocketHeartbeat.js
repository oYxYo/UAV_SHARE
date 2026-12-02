const WebSocket = require('ws');

const DEFAULT_PING_INTERVAL_MS = 5000;
const DEFAULT_PONG_TIMEOUT_MS = 15000;

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getHeartbeatConfig() {
  return {
    pingIntervalMs: parsePositiveInt(process.env.UAV_WS_PING_INTERVAL_MS, DEFAULT_PING_INTERVAL_MS),
    pongTimeoutMs: parsePositiveInt(process.env.UAV_WS_PONG_TIMEOUT_MS, DEFAULT_PONG_TIMEOUT_MS),
  };
}

/**
 * 对 Server → UAV 的 WebSocket 启用心跳：定时 ping，超时无 pong 则 terminate（触发 close → uav_status failed）。
 *
 * 判死只依赖单次 ping 的 pongTimer（UAV_WS_PONG_TIMEOUT_MS）。若仍在等待 pong，
 * 后续 interval 只跳过发 ping，不会因 awaitingPong 提前断开。
 *
 * @param {WebSocket} uavSocket
 * @param {{ onDead?: (reason: string) => void }} [options]
 * @returns {() => void} 停止心跳并清理定时器
 */
function attachUavSocketHeartbeat(uavSocket, options = {}) {
  const { onDead } = options;
  const { pingIntervalMs, pongTimeoutMs } = getHeartbeatConfig();

  let stopped = false;
  let awaitingPong = false;
  let pingTimer = null;
  let pongTimer = null;

  function stop() {
    stopped = true;
    awaitingPong = false;
    if (pingTimer != null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongTimer != null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
  }

  function markDead(reason) {
    if (stopped) return;
    stop();
    const rs = uavSocket.readyState;
    if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) {
      try {
        uavSocket.terminate();
      } catch {
        // ignore
      }
    }
    if (typeof onDead === 'function') {
      onDead(reason);
    }
  }

  function clearPongWait() {
    awaitingPong = false;
    if (pongTimer != null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
  }

  function sendPing() {
    if (stopped || uavSocket.readyState !== WebSocket.OPEN) return;
    // Still waiting on the previous ping: skip this interval tick.
    // Only pongTimer (UAV_WS_PONG_TIMEOUT_MS) may mark the socket dead.
    if (awaitingPong) return;
    awaitingPong = true;
    pongTimer = setTimeout(() => {
      markDead('pong_timeout');
    }, pongTimeoutMs);
    try {
      uavSocket.ping();
    } catch {
      markDead('ping_failed');
    }
  }

  function start() {
    if (stopped) {
      stopped = false;
    }
    clearPongWait();
    if (pingTimer != null) {
      clearInterval(pingTimer);
    }
    pingTimer = setInterval(sendPing, pingIntervalMs);
    sendPing();
  }

  uavSocket.on('pong', clearPongWait);
  uavSocket.on('open', start);
  uavSocket.on('close', stop);
  uavSocket.on('error', stop);

  if (uavSocket.readyState === WebSocket.OPEN) {
    start();
  }

  return stop;
}

module.exports = {
  attachUavSocketHeartbeat,
  getHeartbeatConfig,
  DEFAULT_PING_INTERVAL_MS,
  DEFAULT_PONG_TIMEOUT_MS,
};
