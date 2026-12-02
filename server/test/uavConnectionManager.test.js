'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { afterEach, test } = require('node:test');
const { createUavConnectionManager } = require('../features/uav/uavConnectionManager');

const tempDirs = [];

class FakeWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];

  constructor(url, options = undefined) {
    super();
    this.url = url;
    this.options = options || null;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.terminated = false;
    FakeWebSocket.instances.push(this);
  }

  send(value) {
    this.sent.push(value);
  }

  terminate() {
    this.terminated = true;
    this.readyState = FakeWebSocket.CLOSED;
  }
}

function createFakeClock() {
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    runByDelay(delay) {
      const entry = Array.from(timers.entries()).find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `expected timer with delay ${delay}`);
      timers.delete(entry[0]);
      entry[1].fn();
    },
  };
}

function createFixture(overrides = {}) {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uav-connection-manager-'));
  tempDirs.push(runtimeDir);
  FakeWebSocket.instances = [];
  const clock = createFakeClock();
  const broadcasts = [];
  const manager = createUavConnectionManager({
    runtimeDir,
    WebSocket: FakeWebSocket,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    attachUavSocketHeartbeat: () => () => {},
    attachUavMessageHandlers: (router, meta, broadcast, onMessage) => {
      router.on('message', (raw) => onMessage(meta, JSON.parse(raw.toString())));
    },
    broadcastToClients: (payload) => broadcasts.push(payload),
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    baseLogFields: (fields) => fields,
    snVerifyTimeoutMs: 1000,
    ...overrides,
  });
  return { manager, runtimeDir, clock, broadcasts };
}

function open(socket) {
  socket.readyState = FakeWebSocket.OPEN;
  socket.emit('open');
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

const SERIAL_A = 'UA-TEST-2407-008096-M';
const SERIAL_B = 'UA-TEST-2407-008097-2';

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('register persists UAV metadata', async () => {
  const { manager, runtimeDir } = createFixture();
  await manager.registerUav({ serialNumber: SERIAL_A, id: 'Alpha', ip: '10.0.0.1', port: '9001' });

  const stored = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'uavs.json'), 'utf8'));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].serialNumber, SERIAL_A);
  assert.equal(stored[0].id, 'Alpha');
  assert.equal(stored[0].ip, '10.0.0.1');
  assert.equal(stored[0].port, '9001');
  assert.equal(stored[0].secureMode, 'off');
  assert.ok(typeof stored[0].registeredAt === 'string');
  assert.equal(manager.resolveConnectedUav({ serialNumber: SERIAL_A }).key, SERIAL_A);
});

test('register rejects endpoint conflicts', async () => {
  const { manager } = createFixture();
  await manager.registerUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  await assert.rejects(
    manager.registerUav({ serialNumber: SERIAL_B, ip: '10.0.0.1', port: '9001' }),
    (error) => error?.code === 'endpoint_in_use' && error.conflictSerial === SERIAL_A,
  );
});

test('SN verification succeeds and releases business messages', async () => {
  const received = [];
  const { manager } = createFixture({
    attachUavMessageHandlers: (router, meta, broadcast, onMessage) => {
      router.on('message', (raw) => onMessage(meta, JSON.parse(raw.toString())));
    },
    onMessage: (meta, message) => received.push({ meta, message }),
  });
  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  const socket = FakeWebSocket.instances[0];
  open(socket);
  socket.emit('message', Buffer.from(JSON.stringify({
    type: 'device_info',
    data: { serialNumber: SERIAL_A },
  })), false);
  await tick();
  socket.emit('message', Buffer.from(JSON.stringify({ type: 'robot_state', data: { battery: 88 } })), false);

  const state = manager.findUavStateBySerial(SERIAL_A);
  assert.equal(state.status, 'success');
  assert.equal(state.snVerified, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].message.type, 'robot_state');
});

test('SN mismatch fails and schedules reconnect', () => {
  const { manager, clock, broadcasts } = createFixture();
  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  const socket = FakeWebSocket.instances[0];
  open(socket);
  socket.emit('message', JSON.stringify({
    type: 'device_info',
    data: { serialNumber: SERIAL_B },
  }), false);

  assert.equal(socket.terminated, true);
  assert.equal(manager.findUavStateBySerial(SERIAL_A).status, 'failed');
  assert.ok(Array.from(clock.timers.values()).some((timer) => timer.delay === 5000));
  assert.ok(broadcasts.some((payload) => payload.type === 'uav_status' && payload.data.reason === 'serial_mismatch'));
});

test('SN verification timeout fails the connection', () => {
  const { manager, clock, broadcasts } = createFixture();
  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  const socket = FakeWebSocket.instances[0];
  open(socket);
  clock.runByDelay(1000);

  assert.equal(socket.terminated, true);
  assert.ok(broadcasts.some((payload) => payload.type === 'uav_status' && payload.data.reason === 'serial_verify_timeout'));
});

test('connection error reconnects after the original backoff', () => {
  const { manager, clock } = createFixture();
  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  FakeWebSocket.instances[0].emit('error', new Error('offline'));
  clock.runByDelay(5000);

  assert.equal(FakeWebSocket.instances.length, 2);
  assert.equal(FakeWebSocket.instances[1].url, 'ws://10.0.0.1:9001');
});

test('endpoint change terminates the old socket', async () => {
  const { manager } = createFixture();
  await manager.registerUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  const oldSocket = FakeWebSocket.instances[0];
  await manager.registerUav({ serialNumber: SERIAL_A, ip: '10.0.0.2', port: '9002' });

  assert.equal(oldSocket.terminated, true);
  assert.equal(manager.findUavStateBySerial(SERIAL_A).meta.ip, '10.0.0.2');
  assert.equal(FakeWebSocket.instances.at(-1).url, 'ws://10.0.0.2:9002');
});

test('remove clears connection and persisted metadata', async () => {
  const removed = [];
  const { manager, runtimeDir } = createFixture({ onRemove: (context) => removed.push(context) });
  await manager.registerUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  const socket = FakeWebSocket.instances[0];
  const result = await manager.removeUavFromFleet({ serialNumber: SERIAL_A });

  assert.equal(result.ok, true);
  assert.equal(socket.terminated, true);
  assert.equal(manager.findUavStateBySerial(SERIAL_A), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runtimeDir, 'uavs.json'), 'utf8')), []);
  assert.equal(removed.length, 1);
});

test('shutdown clears reconnect and SN timers', () => {
  const { manager, clock } = createFixture();
  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001' });
  open(FakeWebSocket.instances[0]);
  manager.scheduleReconnect({ serialNumber: SERIAL_A });
  assert.ok(clock.timers.size >= 2);

  manager.shutdown();
  assert.equal(clock.timers.size, 0);
  assert.equal(FakeWebSocket.instances[0].terminated, true);
});

test('tls mode uses wss and rejects cert/SN mismatch', async () => {
  const tlsConfig = {
    mode: 'tls',
    rejectUnauthorized: true,
    handshakeTimeoutMs: 1000,
    denylist: { serialNumbers: new Set(), certSerials: new Set() },
    ca: Buffer.from('ca'),
    cert: Buffer.from('cert'),
    key: Buffer.from('key'),
  };
  const { manager, broadcasts } = createFixture({
    secureModeDefault: 'tls',
    tlsConfig,
    getPeerCertificateFromSocket: () => ({
      subject: { CN: SERIAL_B },
      subjectaltname: `DNS:${SERIAL_B}`,
      valid_to: new Date(Date.now() + 86400000).toUTCString(),
      ext_key_usage: ['serverAuth'],
      serialNumber: 'AB',
    }),
  });

  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001', secureMode: 'tls' });
  const socket = FakeWebSocket.instances[0];
  assert.equal(socket.url, 'wss://10.0.0.1:9001');
  assert.ok(socket.options?.cert);
  open(socket);
  await tick();

  assert.equal(socket.terminated, true);
  assert.ok(
    broadcasts.some(
      (payload) =>
        payload.type === 'uav_status' &&
        payload.data.reason === 'cert_mismatch' &&
        payload.data.secureMode === 'tls',
    ),
  );
});

test('tls mode requires device_info SN to match peer cert SN', async () => {
  const tlsConfig = {
    mode: 'tls',
    rejectUnauthorized: true,
    handshakeTimeoutMs: 1000,
    denylist: { serialNumbers: new Set(), certSerials: new Set() },
    ca: Buffer.from('ca'),
    cert: Buffer.from('cert'),
    key: Buffer.from('key'),
  };
  const { manager, broadcasts } = createFixture({
    secureModeDefault: 'tls',
    tlsConfig,
    getPeerCertificateFromSocket: () => ({
      subject: { CN: SERIAL_A },
      subjectaltname: `DNS:${SERIAL_A}`,
      valid_to: new Date(Date.now() + 86400000).toUTCString(),
      ext_key_usage: ['serverAuth'],
      serialNumber: 'CD',
    }),
  });

  manager.connectUav({ serialNumber: SERIAL_A, ip: '10.0.0.1', port: '9001', secureMode: 'tls' });
  const socket = FakeWebSocket.instances[0];
  open(socket);
  await tick();
  socket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        type: 'device_info',
        data: { serialNumber: SERIAL_B },
      }),
    ),
    false,
  );
  await tick();

  assert.equal(socket.terminated, true);
  assert.ok(
    broadcasts.some(
      (payload) => payload.type === 'uav_status' && payload.data.reason === 'serial_mismatch',
    ),
  );
});
