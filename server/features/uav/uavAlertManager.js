/** UAV 周期性重发 active:true 的推荐间隔（毫秒）。 */
const UAV_ALERT_RESEND_INTERVAL_MS = 5000;

/** 超过该时长未收到同 code 的 active:true 则视为告警已解除（毫秒）。应大于 RESEND_INTERVAL。 */
const DEFAULT_UAV_ALERT_TTL_MS = 10000;

const DEFAULT_SWEEP_INTERVAL_MS = 1000;

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function createUavAlertManager(deps = {}) {
  const ttlMs = parsePositiveInt(deps.ttlMs ?? process.env.UAV_ALERT_TTL_MS, DEFAULT_UAV_ALERT_TTL_MS);
  const sweepIntervalMs = parsePositiveInt(
    deps.sweepIntervalMs ?? process.env.UAV_ALERT_SWEEP_MS,
    DEFAULT_SWEEP_INTERVAL_MS,
  );
  const broadcastToClients = deps.broadcastToClients || (() => {});
  const recordFlightLogEvent = deps.recordFlightLogEvent || (() => null);
  const flightLogEventType = deps.flightLogEventType || 'uav_alert';
  const resolveUavEndpoint = deps.resolveUavEndpoint || (() => ({ ip: '', port: '' }));

  /** @type {Map<string, Map<string, { data: object, lastSeenAt: number }>>} */
  const activeUavAlertsByKey = new Map();
  let sweepTimer = null;

  function getAlertSlotMap(uavKeyStr) {
    let slots = activeUavAlertsByKey.get(uavKeyStr);
    if (!slots) {
      slots = new Map();
      activeUavAlertsByKey.set(uavKeyStr, slots);
    }
    return slots;
  }

  function buildAlertPayload(uavKeyStr, data) {
    const endpoint = resolveUavEndpoint(uavKeyStr);
    return {
      type: 'uav_alert',
      data: {
        ...data,
        serialNumber: uavKeyStr,
        ip: String(endpoint.ip || data.ip || ''),
        port: String(endpoint.port || data.port || ''),
      },
    };
  }

  function logFlightLogTransition(uavKeyStr, { level, code, message, active, timestamp, reason }) {
    try {
      const payload = { level, code, message, active };
      if (reason) payload.reason = reason;
      const ev = recordFlightLogEvent({
        uavKey: uavKeyStr,
        type: flightLogEventType,
        level: level === 'error' ? 'error' : 'warn',
        ts: timestamp,
        payload,
      });
      if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
    } catch {
      // ignore
    }
  }

  function removeAlertSlot(uavKeyStr, code, slotData, { logReason } = {}) {
    const slots = activeUavAlertsByKey.get(uavKeyStr);
    if (!slots) return false;
    if (!slots.has(code)) return false;
    slots.delete(code);
    if (slots.size === 0) activeUavAlertsByKey.delete(uavKeyStr);

    const data = slotData?.data || {};
    const timestamp = new Date().toISOString();
    const cleared = {
      serialNumber: uavKeyStr,
      ip: data.ip || '',
      port: data.port || '',
      level: data.level,
      code,
      message: data.message || '',
      active: false,
      timestamp,
    };
    broadcastToClients(buildAlertPayload(uavKeyStr, cleared));
    logFlightLogTransition(uavKeyStr, {
      level: data.level,
      code,
      message: data.message || '',
      active: false,
      timestamp,
      reason: logReason,
    });
    return true;
  }

  /**
   * @returns {{ broadcast: boolean, logTransition: boolean }}
   */
  function processAlert(uavKeyStr, alertData) {
    if (!alertData || typeof alertData !== 'object') return { broadcast: false, logTransition: false };
    const code = typeof alertData.code === 'string' ? alertData.code : '';
    if (!code || !uavKeyStr) return { broadcast: false, logTransition: false };

    const now = Date.now();
    const seenAt = Date.parse(String(alertData.timestamp || '')) || now;

    if (alertData.active === true) {
      const slots = getAlertSlotMap(uavKeyStr);
      const prev = slots.get(code);
      const isNew = !prev;
      slots.set(code, { data: { ...alertData }, lastSeenAt: seenAt });
      return { broadcast: true, logTransition: isNew };
    }

    if (alertData.active === false) {
      const slots = activeUavAlertsByKey.get(uavKeyStr);
      const prev = slots?.get(code);
      if (prev) {
        removeAlertSlot(uavKeyStr, code, prev);
        return { broadcast: false, logTransition: false };
      }
      return { broadcast: true, logTransition: true };
    }

    return { broadcast: false, logTransition: false };
  }

  function sweepExpiredAlerts() {
    const now = Date.now();
    for (const [uavKeyStr, slots] of activeUavAlertsByKey.entries()) {
      if (!slots || slots.size === 0) continue;
      for (const [code, slot] of [...slots.entries()]) {
        if (now - slot.lastSeenAt > ttlMs) {
          removeAlertSlot(uavKeyStr, code, slot, { logReason: 'heartbeat_timeout' });
        }
      }
    }
  }

  function collectActiveUavAlertsForReplay() {
    const rows = [];
    for (const [uavKeyStr, slots] of activeUavAlertsByKey.entries()) {
      if (!slots || slots.size === 0) continue;
      for (const slot of slots.values()) {
        rows.push(
          buildAlertPayload(uavKeyStr, {
            ...slot.data,
            active: true,
          }),
        );
      }
    }
    rows.sort((a, b) => {
      const ta = Date.parse(String(a?.data?.timestamp || '')) || 0;
      const tb = Date.parse(String(b?.data?.timestamp || '')) || 0;
      return ta - tb;
    });
    return rows;
  }

  function deleteUavAlerts(uavKeyStr) {
    activeUavAlertsByKey.delete(uavKeyStr);
  }

  function clearAll() {
    activeUavAlertsByKey.clear();
  }

  function startSweep() {
    if (sweepTimer) return;
    sweepTimer = setInterval(sweepExpiredAlerts, sweepIntervalMs);
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  }

  function stopSweep() {
    if (!sweepTimer) return;
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  return {
    UAV_ALERT_RESEND_INTERVAL_MS,
    UAV_ALERT_TTL_MS: ttlMs,
    processAlert,
    collectActiveUavAlertsForReplay,
    deleteUavAlerts,
    clearAll,
    startSweep,
    stopSweep,
    sweepExpiredAlerts,
    /** @internal test hook */
    _getActiveAlerts: () => activeUavAlertsByKey,
  };
}

module.exports = {
  UAV_ALERT_RESEND_INTERVAL_MS,
  DEFAULT_UAV_ALERT_TTL_MS,
  createUavAlertManager,
};
