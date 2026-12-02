'use strict';

const assert = require('assert/strict');
const { EventEmitter, once } = require('events');
const { PassThrough } = require('stream');
const { test } = require('node:test');
const {
  BleProvisionManager,
  BleProvisionError,
  publicEvent,
} = require('../features/ble/bleProvisionManager');

function createFakeChild(onCommand) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  let input = '';

  child.stdin.on('data', (chunk) => {
    input += String(chunk);
    let newline = input.indexOf('\n');
    while (newline >= 0) {
      const line = input.slice(0, newline).trim();
      input = input.slice(newline + 1);
      if (line) onCommand(JSON.parse(line), child);
      newline = input.indexOf('\n');
    }
  });
  child.kill = (signal) => {
    child.exitCode = 0;
    queueMicrotask(() => child.emit('close', 0, signal));
    return true;
  };
  return child;
}

function emitJson(child, payload, splitAt = 0) {
  const line = `${JSON.stringify(payload)}\n`;
  if (splitAt > 0) {
    child.stdout.write(line.slice(0, splitAt));
    child.stdout.write(line.slice(splitAt));
  } else {
    child.stdout.write(line);
  }
}

function createManager(onCommand, options = {}) {
  let child;
  const manager = new BleProvisionManager({
    enabled: true,
    scanTimeoutMs: 20,
    scanIntervalMs: 60_000,
    provisionTimeoutMs: 30,
    operationGraceMs: 10,
    stopTimeoutMs: 20,
    spawnImpl: () => {
      child = createFakeChild(onCommand);
      return child;
    },
    ...options,
  });
  return { manager, getChild: () => child };
}

test('publicEvent removes passwords', () => {
  assert.deepEqual(
    publicEvent({ type: 'provision', ssid: 'Factory', password: 'secret' }),
    { type: 'provision', ssid: 'Factory' },
  );
});

test('manager parses split NDJSON, caches devices, and completes scans', async () => {
  const { manager, getChild } = createManager((command, child) => {
    if (command.type === 'scan') {
      emitJson(
        child,
        {
          type: 'device_found',
          requestId: command.requestId,
          address: 'AA:BB',
          name: 'UAV-A1B2',
          rssi: -42,
        },
        11,
      );
      emitJson(child, { type: 'scan_complete', requestId: command.requestId, count: 1 });
    } else if (command.type === 'shutdown') {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('close', 0, null));
    }
  });

  await manager.start();
  const child = getChild();
  emitJson(child, { type: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const result = await manager.scan();
  assert.equal(result.count, 1);
  assert.deepEqual(manager.getStatus().devices[0], {
    address: 'AA:BB',
    name: 'UAV-A1B2',
    rssi: -42,
    lastSeenAt: manager.getStatus().devices[0].lastSeenAt,
  });
  await manager.stop();
  assert.equal(manager.getStatus().running, false);
});

test('successful provision result waits for UAV registration', async () => {
  const registered = [];
  const events = [];
  const { manager, getChild } = createManager(
    (command, child) => {
      if (command.type === 'scan') {
        emitJson(child, { type: 'scan_complete', requestId: command.requestId, count: 0 });
      } else if (command.type === 'provision') {
        emitJson(child, {
          type: 'provision_result',
          requestId: command.requestId,
          address: command.address,
          ok: true,
          ip: '10.6.0.8',
          wsPort: 8071,
          uavId: 'UAV-A1B2',
          serialNumber: 'UA-6F04-2407-000001-W',
        });
      } else if (command.type === 'shutdown') {
        child.exitCode = 0;
        queueMicrotask(() => child.emit('close', 0, null));
      }
    },
    {
      onProvisioned: async (result) => {
        registered.push(result.serialNumber);
        return { serialNumber: result.serialNumber, ip: result.ip, port: String(result.wsPort) };
      },
    },
  );
  manager.on('event', (event) => events.push(event));
  await manager.start();
  emitJson(getChild(), { type: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 5));

  const result = await manager.provision({
    address: 'AA:BB',
    ssid: 'Factory',
    password: 'must-not-leak',
  });
  assert.deepEqual(registered, ['UA-6F04-2407-000001-W']);
  assert.equal(result.registration.port, '8071');
  assert.equal(JSON.stringify(events).includes('must-not-leak'), false);
  await manager.stop();
});

test('discovering a UAV does not provision it before user selection', async () => {
  const commands = [];
  const { manager, getChild } = createManager((command, child) => {
    commands.push(command);
    if (command.type === 'scan') {
      emitJson(child, {
        type: 'device_found',
        requestId: command.requestId,
        address: 'CC:DD',
        name: 'UAV-C3D4',
      });
      emitJson(child, { type: 'scan_complete', requestId: command.requestId, count: 1 });
    } else if (command.type === 'shutdown') {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('close', 0, null));
    }
  });

  await manager.start();
  emitJson(getChild(), { type: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 15));

  assert.equal(manager.getStatus().devices[0].address, 'CC:DD');
  assert.equal(commands.some((command) => command.type === 'provision'), false);
  await manager.stop();
});

test('provision timeout rejects with a stable reason', async () => {
  const { manager, getChild } = createManager((command, child) => {
    if (command.type === 'scan') {
      emitJson(child, { type: 'scan_complete', requestId: command.requestId, count: 0 });
    } else if (command.type === 'shutdown') {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('close', 0, null));
    }
  });
  await manager.start();
  emitJson(getChild(), { type: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await assert.rejects(
    manager.provision({ address: 'AA:BB', ssid: 'Factory' }),
    (error) => error instanceof BleProvisionError && error.reason === 'provision_timeout',
  );
  await manager.stop();
});

test('unexpected sidecar exit rejects pending operations', async () => {
  const { manager, getChild } = createManager((command, child) => {
    if (command.type === 'scan') {
      emitJson(child, { type: 'scan_complete', requestId: command.requestId, count: 0 });
    }
  });
  await manager.start();
  const child = getChild();
  emitJson(child, { type: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 15));
  const pending = manager.provision({ address: 'AA:BB', ssid: 'Factory' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  child.exitCode = 1;
  child.emit('close', 1, null);
  await assert.rejects(
    pending,
    (error) =>
      error instanceof BleProvisionError &&
      (error.reason === 'sidecar_exited' || error.reason === 'sidecar_not_ready'),
  );
  assert.equal(manager.getStatus().running, false);
});

test('protocol errors are observable without crashing the manager', async () => {
  const { manager, getChild } = createManager((command, child) => {
    if (command.type === 'shutdown') {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('close', 0, null));
    }
  });
  await manager.start();
  const eventPromise = once(manager, 'event');
  getChild().stdout.write('{not-json}\n');
  const [event] = await eventPromise;
  assert.equal(event.reason, 'invalid_json');
  await manager.stop();
});
