'use strict';

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { EventEmitter } = require('events');
const { attachUavMessageHandlers } = require('./robotStateHandler');
const { attachUavSocketHeartbeat } = require('./uavSocketHeartbeat');
const { normalizeSerialNumber, isValidSerialNumber } = require('./uavSerial');
const {
  normalizeSecureMode,
  buildUavWebSocketTlsOptions,
  verifyUavPeerCert,
  getPeerCertificateFromSocket,
} = require('./uavTls');

function createUavConnectionManager(deps = {}) {
  const WebSocketImpl = deps.WebSocket || WebSocket;
  const fsp = deps.fsp || fs.promises;
  const storePath = deps.storePath || path.join(deps.runtimeDir || process.cwd(), 'uavs.json');
  const logger = deps.logger || { debug() {}, info() {}, warn() {}, error() {} };
  const baseLogFields = deps.baseLogFields || ((fields) => fields);
  const broadcastToClients = deps.broadcastToClients || (() => {});
  const onMessage = deps.onMessage || (() => {});
  const onBinaryFrame = deps.onBinaryFrame || (() => {});
  const onRemove = deps.onRemove || (async () => {});
  const onPurge = deps.onPurge || (async () => null);
  const getUavBusyInfo = deps.getUavBusyInfo || (() => ({ busy: false }));
  const attachMessageHandlers = deps.attachUavMessageHandlers || attachUavMessageHandlers;
  const attachHeartbeat = deps.attachUavSocketHeartbeat || attachUavSocketHeartbeat;
  const setTimer = deps.setTimeout || setTimeout;
  const clearTimer = deps.clearTimeout || clearTimeout;
  const now = deps.now || Date.now;
  const defaultSecureMode = normalizeSecureMode(deps.secureModeDefault ?? process.env.UAV_SECURE_MODE, 'off');
  const tlsConfig = deps.tlsConfig || null;
  const verifyPeerCert = deps.verifyUavPeerCert || verifyUavPeerCert;
  const getPeerCert = deps.getPeerCertificateFromSocket || getPeerCertificateFromSocket;
  const snVerifyTimeoutMs = Number.isFinite(deps.snVerifyTimeoutMs) && deps.snVerifyTimeoutMs > 0
    ? deps.snVerifyTimeoutMs
    : (() => {
        const value = Number(process.env.UAV_SN_VERIFY_TIMEOUT_MS);
        return Number.isFinite(value) && value > 0 ? value : 10000;
      })();
  const tlsHandshakeTimeoutMs = Number.isFinite(deps.tlsHandshakeTimeoutMs) && deps.tlsHandshakeTimeoutMs > 0
    ? deps.tlsHandshakeTimeoutMs
    : (tlsConfig?.handshakeTimeoutMs || 10000);

  const uavStates = new Map();
  const testUavMessageRouters = new Map();
  let storeWriteQueue = Promise.resolve();
  let stopped = false;

  function getUavKey(meta) {
    return normalizeSerialNumber(meta && meta.serialNumber) || '';
  }

  function endpointKey(ip, port) {
    return `${String(ip || '').trim()}:${String(port || '').trim()}`;
  }

  function findUavStateByEndpoint(ip, port) {
    const tip = String(ip || '').trim();
    const tport = String(port || '').trim();
    if (!tip || !tport) return null;
    for (const state of uavStates.values()) {
      if (state?.meta && String(state.meta.ip) === tip && String(state.meta.port) === tport) {
        return state;
      }
    }
    return null;
  }

  function findUavStateBySerial(serialNumber) {
    const key = normalizeSerialNumber(serialNumber);
    return key ? uavStates.get(key) || null : null;
  }

  function resolveConnectedUav({ ip, port, serialNumber } = {}) {
    const sn = normalizeSerialNumber(serialNumber);
    if (sn) {
      const state = uavStates.get(sn);
      if (state) return { key: sn, state, meta: state.meta };
    }
    const state = findUavStateByEndpoint(ip, port);
    if (!state) return { key: null, state: null, meta: null };
    return { key: getUavKey(state.meta), state, meta: state.meta };
  }

  function uavOutboundCommandData(stateOrKey, extra = {}) {
    const meta = stateOrKey?.meta || null;
    const sn =
      (meta && getUavKey(meta)) ||
      (typeof stateOrKey === 'string' ? normalizeSerialNumber(stateOrKey) : null) ||
      normalizeSerialNumber(extra.serialNumber);
    const ip = (meta && meta.ip) || extra.ip;
    const out = { ...extra };
    if (sn) out.serialNumber = sn;
    if (ip != null && out.ip == null) out.ip = String(ip);
    return out;
  }

  function resolveMetaSecureMode(meta) {
    return normalizeSecureMode(meta?.secureMode, defaultSecureMode);
  }

  function getOrCreateUavState(meta) {
    const sn = getUavKey(meta);
    if (!sn) throw new Error('missing_serial_number');
    const id = meta.id || sn;
    const ip = String(meta.ip || '').trim();
    const port = String(meta.port || '').trim();
    const secureMode = resolveMetaSecureMode(meta);
    let state = uavStates.get(sn);
    if (!state) {
      state = {
        meta: { serialNumber: sn, id, ip, port, secureMode },
        status: 'failed',
        createdAt: now(),
        socket: null,
        timer: null,
        snVerified: false,
        snVerifyTimer: null,
        peerCertSerial: null,
        tlsVerified: secureMode !== 'tls',
      };
      uavStates.set(sn, state);
    } else {
      state.meta = {
        serialNumber: sn,
        id: id || state.meta.id,
        ip: ip || state.meta.ip,
        port: port || state.meta.port,
        secureMode: meta?.secureMode != null ? secureMode : resolveMetaSecureMode(state.meta),
      };
    }
    return state;
  }

  function getStats() {
    let connected = 0;
    for (const state of uavStates.values()) {
      if (state.status === 'success') connected += 1;
    }
    return { total: uavStates.size, connected };
  }

  async function atomicWriteJson(filePath, payloadText) {
    const dir = path.dirname(filePath);
    await fsp.mkdir(dir, { recursive: true });
    const base = path.basename(filePath);
    const tmpPath = path.join(dir, `.${base}.tmp-${process.pid}-${now()}`);
    await fsp.writeFile(tmpPath, payloadText, 'utf-8');
    await fsp.rename(tmpPath, filePath);
  }

  async function loadUavStore() {
    try {
      const raw = await fsp.readFile(storePath, 'utf-8');
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      logger.error(
        baseLogFields({ route: 'UAV_STORE_LOAD', error: error?.message || 'uav_store_load_failed' }),
        'Failed to load UAV store',
      );
    }
    return [];
  }

  function saveUavStore(list) {
    const payload = JSON.stringify(list, null, 2);
    storeWriteQueue = storeWriteQueue
      .then(() => atomicWriteJson(storePath, payload))
      .catch((error) => {
        logger.error(
          baseLogFields({ route: 'UAV_STORE_SAVE', error: error?.message || 'uav_store_save_failed' }),
          'Failed to save UAV store',
        );
      });
    return storeWriteQueue;
  }

  async function findStoredUavBySerial(serialNumber) {
    const key = normalizeSerialNumber(serialNumber);
    if (!key) return null;
    const list = await loadUavStore();
    return list.find((uav) => normalizeSerialNumber(uav?.serialNumber) === key) || null;
  }

  async function upsertUavStoreMeta(meta) {
    const sn = getUavKey(meta);
    if (!sn) throw new Error('missing_serial_number');
    const list = await loadUavStore();
    const metaToSave = {
      serialNumber: sn,
      id: meta.id || sn,
      ip: String(meta.ip || '').trim(),
      port: String(meta.port || '').trim(),
      secureMode: resolveMetaSecureMode(meta),
    };
    if (meta.registeredAt) metaToSave.registeredAt = meta.registeredAt;
    const existingIndex = list.findIndex((uav) => normalizeSerialNumber(uav?.serialNumber) === sn);
    const endpointConflict = list.find(
      (uav) =>
        uav &&
        String(uav.ip) === metaToSave.ip &&
        String(uav.port) === metaToSave.port &&
        normalizeSerialNumber(uav.serialNumber) !== sn,
    );
    if (endpointConflict) {
      const error = new Error('endpoint_in_use');
      error.code = 'endpoint_in_use';
      error.conflictSerial = normalizeSerialNumber(endpointConflict.serialNumber);
      throw error;
    }
    if (existingIndex >= 0) list[existingIndex] = { ...list[existingIndex], ...metaToSave };
    else list.push(metaToSave);
    await saveUavStore(list);
    return metaToSave;
  }

  async function renameUav({ ip, port, id }) {
    const list = await loadUavStore();
    const index = list.findIndex((uav) => uav.ip === ip && uav.port === port);
    if (index < 0) return false;
    list[index].id = id;
    await saveUavStore(list);
    const state = findUavStateByEndpoint(ip, port);
    if (state) state.meta.id = id;
    return true;
  }

  function clearSnVerifyTimer(state) {
    if (state?.snVerifyTimer) {
      clearTimer(state.snVerifyTimer);
      state.snVerifyTimer = null;
    }
  }

  function safeTerminateSocket(socket) {
    if (!socket) return;
    try {
      socket.removeAllListeners();
      socket.on('error', () => {});
      if (socket.readyState !== WebSocketImpl.CLOSED) socket.terminate();
    } catch {
      // ignore
    }
  }

  function stopState(state) {
    if (!state) return;
    clearSnVerifyTimer(state);
    clearTlsHandshakeTimer(state);
    if (state.timer) {
      clearTimer(state.timer);
      state.timer = null;
    }
    if (state.stopHeartbeat) {
      try {
        state.stopHeartbeat();
      } catch {
        // ignore
      }
      state.stopHeartbeat = null;
    }
    if (state.socket) {
      safeTerminateSocket(state.socket);
      state.socket = null;
    }
  }

  function computeRetryDelay(state) {
    return now() - state.createdAt < 20 * 60 * 1000 ? 5000 : 10 * 1000;
  }

  function scheduleReconnect(meta) {
    const key = getUavKey(meta);
    const state = uavStates.get(key);
    if (!state || state.removing || stopped) return;
    if (state.timer) clearTimer(state.timer);
    const delay = computeRetryDelay(state);
    state.timer = setTimer(() => {
      state.timer = null;
      const latest = uavStates.get(key);
      if (!latest || latest.removing || stopped) return;
      connectUav(latest.meta);
    }, delay);
  }

  async function buildUavListPayload({ includeConnecting = true } = {}) {
    const stored = await loadUavStore();
    return stored.map((meta) => {
      const state = uavStates.get(getUavKey(meta));
      const status =
        state &&
        (state.status === 'success' ||
          state.status === 'failed' ||
          (includeConnecting && state.status === 'connecting'))
          ? state.status
          : '历史';
      return { ...meta, status };
    });
  }

  async function broadcastUavList() {
    const data = await buildUavListPayload();
    broadcastToClients({ type: 'uav_list', data });
  }

  function sendUavStatus(meta, status, extra = {}) {
    broadcastToClients({
      type: 'uav_status',
      data: {
        serialNumber: getUavKey(meta),
        id: meta?.id ? String(meta.id) : '',
        ip: meta.ip,
        port: meta.port,
        status,
        secureMode: resolveMetaSecureMode(meta),
        ...extra,
      },
    });
  }

  function verifyReportedSerial(meta, reportedRaw) {
    const expected = getUavKey(meta);
    const reported = normalizeSerialNumber(reportedRaw);
    if (!reported || !isValidSerialNumber(reported)) {
      return { ok: false, error: 'invalid_serial_number' };
    }
    if (expected && reported !== expected) return { ok: false, error: 'serial_mismatch' };
    return { ok: true, serialNumber: reported };
  }

  async function markUavSnVerified(state, meta, serialNumber) {
    if (!state) return;
    const secureMode = resolveMetaSecureMode(meta || state.meta);
    if (secureMode === 'tls') {
      const peerSerial = state.peerCertSerial || null;
      if (!state.tlsVerified || !peerSerial) {
        failUavSnVerify(state, meta || state.meta, state.socket, 'cert_mismatch');
        return;
      }
      if (normalizeSerialNumber(serialNumber) !== normalizeSerialNumber(peerSerial)) {
        failUavSnVerify(state, meta || state.meta, state.socket, 'cert_mismatch');
        return;
      }
    }
    clearSnVerifyTimer(state);
    state.snVerified = true;
    const nextMeta = {
      serialNumber,
      id: meta.id || state.meta.id || serialNumber,
      ip: String(meta.ip || state.meta.ip),
      port: String(meta.port || state.meta.port),
      secureMode,
    };
    state.meta = nextMeta;
    state.status = 'success';
    try {
      await upsertUavStoreMeta(nextMeta);
    } catch (error) {
      logger.error(
        baseLogFields({
          uavKey: serialNumber,
          route: 'UAV_STORE_SAVE',
          error: error?.message || 'persist_uav_store_on_sn_verified_failed',
        }),
        'Failed to persist UAV store after SN verify',
      );
    }
    sendUavStatus(nextMeta, 'success');
    await broadcastUavList();
  }

  function failUavSnVerify(state, meta, uavSocket, error) {
    if (!state) return;
    clearSnVerifyTimer(state);
    state.snVerified = false;
    state.status = 'failed';
    logger.warn(
      baseLogFields({ uavKey: getUavKey(meta) || null, route: 'UAV_SN_VERIFY', error }),
      `UAV SN verification failed: ${error}`,
    );
    sendUavStatus(meta, 'failed', { reason: error });
    if (uavSocket && state.socket === uavSocket) {
      safeTerminateSocket(uavSocket);
      state.socket = null;
    }
    scheduleReconnect(meta);
  }

  function createBusinessRouter(meta) {
    const router = new EventEmitter();
    router.readyState = WebSocketImpl.OPEN;
    attachMessageHandlers(router, meta, broadcastToClients, onMessage);
    return router;
  }

  function parseTextMessage(data) {
    try {
      const text = typeof data === 'string' ? data : data.toString();
      const message = JSON.parse(text);
      return message && typeof message === 'object' ? message : null;
    } catch {
      return null;
    }
  }

  function clearTlsHandshakeTimer(state) {
    if (state?.tlsHandshakeTimer) {
      clearTimer(state.tlsHandshakeTimer);
      state.tlsHandshakeTimer = null;
    }
  }

  function failUavTls(state, meta, uavSocket, reason) {
    if (!state) return;
    clearTlsHandshakeTimer(state);
    clearSnVerifyTimer(state);
    state.snVerified = false;
    state.tlsVerified = false;
    state.peerCertSerial = null;
    state.status = 'failed';
    logger.warn(
      baseLogFields({ uavKey: getUavKey(meta) || null, route: 'UAV_TLS_VERIFY', error: reason }),
      `UAV TLS verification failed: ${reason}`,
    );
    sendUavStatus(meta, 'failed', { reason });
    if (uavSocket && state.socket === uavSocket) {
      safeTerminateSocket(uavSocket);
      state.socket = null;
    }
    scheduleReconnect(meta);
  }

  function verifyTlsPeerOnOpen(state, meta, uavSocket) {
    const secureMode = resolveMetaSecureMode(meta);
    if (secureMode !== 'tls') {
      state.tlsVerified = true;
      state.peerCertSerial = null;
      return { ok: true };
    }
    const peerCert = getPeerCert(uavSocket);
    const verified = verifyPeerCert(peerCert, {
      expectedSerial: getUavKey(meta),
      denylist: tlsConfig?.denylist,
      nowMs: now(),
    });
    if (!verified.ok) {
      return { ok: false, reason: verified.reason || 'tls_handshake_failed' };
    }
    state.tlsVerified = true;
    state.peerCertSerial = verified.peerSerial || getUavKey(meta);
    return { ok: true, peerSerial: state.peerCertSerial };
  }

  function connectUav(meta) {
    const sn = getUavKey(meta);
    if (!sn) {
      logger.error(baseLogFields({ uavKey: null, route: 'UAV_CONNECT', error: 'missing_serial_number' }), 'Refuse to connect UAV without serialNumber');
      return null;
    }
    const id = meta.id || sn;
    const ip = String(meta.ip || '').trim();
    const port = String(meta.port || '').trim();
    if (!ip || !port) {
      logger.error(baseLogFields({ uavKey: sn, route: 'UAV_CONNECT', error: 'missing_endpoint' }), 'Refuse to connect UAV without ip/port');
      return null;
    }
    stopped = false;
    const secureMode = resolveMetaSecureMode(meta);
    if (secureMode === 'tls' && (!tlsConfig || tlsConfig.mode !== 'tls')) {
      logger.error(
        baseLogFields({ uavKey: sn, route: 'UAV_CONNECT', error: 'secure_mode_unsupported' }),
        `UAV ${id} requested tls but server UAV_SECURE_MODE is off / TLS material missing`,
      );
      const state = getOrCreateUavState({ serialNumber: sn, id, ip, port, secureMode });
      state.status = 'failed';
      sendUavStatus(state.meta, 'failed', { reason: 'secure_mode_unsupported' });
      return null;
    }
    const state = getOrCreateUavState({ serialNumber: sn, id, ip, port, secureMode });
    const liveMeta = state.meta;
    const scheme = secureMode === 'tls' ? 'wss' : 'ws';
    const url = `${scheme}://${ip}:${port}`;
    logger.info(
      baseLogFields({
        uavKey: sn,
        route: 'UAV_CONNECT',
        status: 100,
        endpoint: endpointKey(ip, port),
        secureMode,
      }),
      `Attempting to connect UAV ${id} at ${url}`,
    );
    if (state.socket?.readyState === WebSocketImpl.OPEN && state.snVerified && state.status === 'success') {
      logger.info(baseLogFields({ uavKey: sn, route: 'UAV_CONNECT', status: 200 }), `UAV ${id} already connected`);
      return state.socket;
    }

    state.status = 'connecting';
    state.snVerified = false;
    state.tlsVerified = secureMode !== 'tls';
    state.peerCertSerial = null;
    clearSnVerifyTimer(state);
    clearTlsHandshakeTimer(state);
    if (state.stopHeartbeat) state.stopHeartbeat();
    state.stopHeartbeat = null;
    if (state.socket && state.socket.readyState !== WebSocketImpl.CLOSED) safeTerminateSocket(state.socket);

    const tlsOptions =
      secureMode === 'tls'
        ? (deps.buildUavWebSocketTlsOptions || buildUavWebSocketTlsOptions)(tlsConfig, {
            expectedSerial: sn,
            servername: ip,
          })
        : {};
    const uavSocket = Object.keys(tlsOptions).length
      ? new WebSocketImpl(url, tlsOptions)
      : new WebSocketImpl(url);
    const router = createBusinessRouter(liveMeta);
    state.socket = uavSocket;
    state.router = router;
    state.stopHeartbeat = attachHeartbeat(uavSocket, {
      onDead(reason) {
        logger.warn(
          baseLogFields({ uavKey: sn, route: 'UAV_HEARTBEAT', error: reason }),
          `UAV ${id} heartbeat failed (${reason})`,
        );
      },
    });

    if (secureMode === 'tls') {
      state.tlsHandshakeTimer = setTimer(() => {
        if (state.socket !== uavSocket || state.removing) return;
        if (uavSocket.readyState === WebSocketImpl.OPEN && state.tlsVerified) return;
        failUavTls(state, state.meta, uavSocket, 'tls_handshake_failed');
      }, tlsHandshakeTimeoutMs);
    }

    uavSocket.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!state.snVerified) return;
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
        void Promise.resolve(onBinaryFrame(state.meta, buffer));
        return;
      }
      const message = parseTextMessage(data);
      if (!message) return;
      if (message.type === 'device_info') {
        if (state.snVerified) return;
        const reported = message.data && typeof message.data === 'object' ? message.data.serialNumber : null;
        const verified = verifyReportedSerial(state.meta, reported);
        if (!verified.ok) {
          failUavSnVerify(state, state.meta, uavSocket, verified.error);
          return;
        }
        void markUavSnVerified(state, state.meta, verified.serialNumber);
        return;
      }
      if (!state.snVerified) {
        if (message.type === 'robot_state' && message.data?.serialNumber) {
          const verified = verifyReportedSerial(state.meta, message.data.serialNumber);
          if (!verified.ok) {
            failUavSnVerify(state, state.meta, uavSocket, verified.error);
            return;
          }
          void markUavSnVerified(state, state.meta, verified.serialNumber).then(() => {
            router.emit('message', data);
          });
        }
        return;
      }
      router.emit('message', data);
    });

    uavSocket.on('open', () => {
      clearTlsHandshakeTimer(state);
      const tlsResult = verifyTlsPeerOnOpen(state, state.meta, uavSocket);
      if (!tlsResult.ok) {
        failUavTls(state, state.meta, uavSocket, tlsResult.reason);
        return;
      }
      logger.info(
        baseLogFields({
          uavKey: sn,
          route: 'UAV_SOCKET_OPEN',
          status: 100,
          endpoint: endpointKey(ip, port),
          secureMode,
        }),
        `UAV ${id} socket open, waiting for device_info SN verify`,
      );
      state.status = 'connecting';
      state.snVerified = false;
      sendUavStatus(state.meta, 'connecting');
      clearSnVerifyTimer(state);
      state.snVerifyTimer = setTimer(() => {
        if (state.socket !== uavSocket || state.snVerified || state.removing) return;
        failUavSnVerify(state, state.meta, uavSocket, 'serial_verify_timeout');
      }, snVerifyTimeoutMs);
    });

    uavSocket.on('error', (error) => {
      if (state.socket !== uavSocket || state.removing || !uavStates.has(sn)) return;
      clearTlsHandshakeTimer(state);
      clearSnVerifyTimer(state);
      state.snVerified = false;
      state.tlsVerified = false;
      const reason =
        error?.reason ||
        error?.code ||
        (secureMode === 'tls' ? 'tls_handshake_failed' : null);
      logger.error(
        baseLogFields({
          uavKey: sn,
          route: 'UAV_SOCKET_ERROR',
          error: error?.message || 'uav_connection_error',
          reason,
        }),
        `UAV ${id} connection error`,
      );
      state.status = 'failed';
      sendUavStatus(state.meta, 'failed', reason ? { reason: String(reason) } : {});
      scheduleReconnect(state.meta);
    });

    uavSocket.on('close', () => {
      if (state.socket !== uavSocket || state.removing || !uavStates.has(sn)) return;
      clearTlsHandshakeTimer(state);
      clearSnVerifyTimer(state);
      state.snVerified = false;
      state.tlsVerified = false;
      if (state.stopHeartbeat) state.stopHeartbeat();
      state.stopHeartbeat = null;
      logger.warn(baseLogFields({ uavKey: sn, route: 'UAV_SOCKET_CLOSE', status: 499 }), `UAV ${id} disconnected`);
      state.status = 'failed';
      state.socket = null;
      sendUavStatus(state.meta, 'failed');
      scheduleReconnect(state.meta);
    });
    return uavSocket;
  }

  async function registerUav(input) {
    const id = typeof input?.id === 'string' ? input.id.trim() : '';
    const ip = String(input?.ip || '').trim();
    const port = String(input?.port || '').trim();
    const sn = normalizeSerialNumber(input?.serialNumber);
    const secureMode = normalizeSecureMode(input?.secureMode, defaultSecureMode);
    if (!sn || !isValidSerialNumber(sn)) {
      const error = new Error('invalid_serial_number');
      error.code = 'invalid_serial_number';
      throw error;
    }
    if (!ip || !port) {
      const error = new Error('missing_fields');
      error.code = 'missing_fields';
      throw error;
    }
    if (secureMode === 'tls' && (!tlsConfig || tlsConfig.mode !== 'tls')) {
      const error = new Error('secure_mode_unsupported');
      error.code = 'secure_mode_unsupported';
      throw error;
    }
    const meta = {
      serialNumber: sn,
      id: id || sn,
      ip,
      port,
      secureMode,
      registeredAt: typeof input?.registeredAt === 'string' ? input.registeredAt : new Date(now()).toISOString(),
    };
    const existing = uavStates.get(sn);
    try {
      await upsertUavStoreMeta(meta);
    } catch (error) {
      if (error?.code === 'endpoint_in_use') throw error;
      const wrapped = new Error('persist_failed');
      wrapped.code = 'persist_failed';
      wrapped.cause = error;
      throw wrapped;
    }
    const endpointChanged =
      existing &&
      (String(existing.meta?.ip || '') !== ip || String(existing.meta?.port || '') !== port);
    if (existing?.timer) {
      clearTimer(existing.timer);
      existing.timer = null;
    }
    if (endpointChanged && existing.socket) {
      existing.removing = true;
      clearSnVerifyTimer(existing);
      clearTlsHandshakeTimer(existing);
      safeTerminateSocket(existing.socket);
      existing.socket = null;
      existing.removing = false;
    }
    getOrCreateUavState(meta);
    connectUav(meta);
    await broadcastUavList();
    return meta;
  }

  async function removeUavFromFleet(meta, { purgeBusinessData = false } = {}) {
    const sn = getUavKey(meta) || normalizeSerialNumber(meta?.serialNumber);
    const ip = String(meta?.ip || '').trim();
    const port = String(meta?.port || '').trim();
    let state = sn ? uavStates.get(sn) : null;
    if (!state && ip && port) state = findUavStateByEndpoint(ip, port);
    const key = state ? getUavKey(state.meta) : sn;
    if (!key) return { ok: false, error: 'missing_fields' };
    const busy = getUavBusyInfo(key);
    if (busy.busy) return { ok: false, error: 'uav_busy', busy };

    const id = state?.meta?.id || meta.id || '';
    const endpointIp = state?.meta?.ip || ip;
    const endpointPort = state?.meta?.port || port;
    if (state) {
      state.removing = true;
      stopState(state);
      uavStates.delete(key);
    }
    testUavMessageRouters.delete(key);
    const removeContext = {
      key,
      id,
      ip: endpointIp,
      port: endpointPort,
      purgeBusinessData,
    };
    await onRemove(removeContext);
    const list = await loadUavStore();
    await saveUavStore(list.filter((uav) => normalizeSerialNumber(uav?.serialNumber) !== key));
    const purged = purgeBusinessData ? await onPurge(removeContext) : null;
    await broadcastUavList();
    broadcastToClients({
      type: 'uav_removed',
      data: {
        serialNumber: key,
        id,
        ip: endpointIp,
        port: endpointPort,
        purged: Boolean(purgeBusinessData),
        purgeDetail: purged,
      },
    });
    logger.info(
      baseLogFields({ uavKey: key, route: 'WS_REMOVE_UAV', purged: Boolean(purgeBusinessData) }),
      'UAV removed from fleet',
    );
    return { ok: true, serialNumber: key, id, ip: endpointIp, port: endpointPort, purged };
  }

  async function bootstrapStoredUavs() {
    stopped = false;
    const stored = await loadUavStore();
    if (!stored.length) return;
    logger.info({
      requestId: null,
      uavKey: null,
      taskId: null,
      route: 'SERVER_STARTUP',
      status: 200,
      error: null,
      count: stored.length,
    }, 'stored_uav_configs_loaded');
    const valid = [];
    const dropped = [];
    for (const meta of stored) {
      const sn = normalizeSerialNumber(meta?.serialNumber);
      if (!sn || !meta.ip || !meta.port) {
        dropped.push(meta);
        continue;
      }
      const normalized = {
        serialNumber: sn,
        id: meta.id || sn,
        ip: String(meta.ip).trim(),
        port: String(meta.port).trim(),
        secureMode: normalizeSecureMode(meta.secureMode, defaultSecureMode),
        registeredAt: meta.registeredAt,
      };
      valid.push(normalized);
      getOrCreateUavState(normalized);
      connectUav(normalized);
    }
    if (dropped.length) {
      logger.warn({
        requestId: null,
        uavKey: null,
        taskId: null,
        route: 'SERVER_STARTUP',
        status: 200,
        error: 'dropped_uavs_without_serial',
        count: dropped.length,
      }, 'Skipped stored UAV entries without valid serialNumber');
      await saveUavStore(valid);
    }
  }

  function setMockUavConnection(meta, socket, status = 'success') {
    const sn = getUavKey(meta);
    if (!sn) throw new Error('setMockUavConnection requires serialNumber');
    const state = getOrCreateUavState({
      serialNumber: sn,
      id: meta.id || sn,
      ip: String(meta.ip || '').trim(),
      port: String(meta.port || '').trim(),
      secureMode: normalizeSecureMode(meta.secureMode, defaultSecureMode),
    });
    state.socket = socket;
    state.status = status;
    state.snVerified = status === 'success' || status === 'connecting';
    state.tlsVerified = true;
    state.peerCertSerial = sn;
    clearSnVerifyTimer(state);
    return state;
  }

  function getTestUavMessageRouter(meta) {
    const key = getUavKey(meta);
    let router = testUavMessageRouters.get(key);
    if (!router) {
      router = createBusinessRouter(meta);
      testUavMessageRouters.set(key, router);
    }
    return router;
  }

  function emitUavMessage(meta, message) {
    getTestUavMessageRouter(meta).emit('message', JSON.stringify(message));
  }

  function shutdown({ clearStates = false } = {}) {
    stopped = true;
    for (const state of uavStates.values()) stopState(state);
    testUavMessageRouters.clear();
    if (clearStates) uavStates.clear();
  }

  function reset() {
    shutdown({ clearStates: true });
    stopped = false;
  }

  return {
    registerUav,
    connectUav,
    removeUavFromFleet,
    bootstrapStoredUavs,
    shutdown,
    reset,
    getUavKey,
    endpointKey,
    findUavStateByEndpoint,
    findUavStateBySerial,
    resolveStateFromIpPort: findUavStateByEndpoint,
    resolveConnectedUav,
    getOrCreateUavState,
    getStats,
    uavOutboundCommandData,
    loadUavStore,
    saveUavStore,
    findStoredUavBySerial,
    upsertUavStoreMeta,
    renameUav,
    buildUavListPayload,
    broadcastUavList,
    scheduleReconnect,
    verifyReportedSerial,
    setMockUavConnection,
    emitUavMessage,
    listStates: () => Array.from(uavStates.values()),
  };
}

module.exports = {
  createUavConnectionManager,
};
