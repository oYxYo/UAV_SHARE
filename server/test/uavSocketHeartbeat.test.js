const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { attachUavSocketHeartbeat } = require('../features/uav/uavSocketHeartbeat');

function createMockUavSocket() {
  const socket = new EventEmitter();
  socket.readyState = WebSocket.CONNECTING;
  socket.pingCount = 0;
  socket.ping = () => {
    socket.pingCount += 1;
  };
  socket.terminate = () => {
    socket.readyState = WebSocket.CLOSED;
    socket.emit('close');
  };
  return socket;
}

function withHeartbeatEnv(intervalMs, pongTimeoutMs, fn) {
  const prevInterval = process.env.UAV_WS_PING_INTERVAL_MS;
  const prevTimeout = process.env.UAV_WS_PONG_TIMEOUT_MS;
  process.env.UAV_WS_PING_INTERVAL_MS = String(intervalMs);
  process.env.UAV_WS_PONG_TIMEOUT_MS = String(pongTimeoutMs);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevInterval === undefined) delete process.env.UAV_WS_PING_INTERVAL_MS;
      else process.env.UAV_WS_PING_INTERVAL_MS = prevInterval;
      if (prevTimeout === undefined) delete process.env.UAV_WS_PONG_TIMEOUT_MS;
      else process.env.UAV_WS_PONG_TIMEOUT_MS = prevTimeout;
    });
}

test('attachUavSocketHeartbeat terminates when pong is missing', async () => {
  await withHeartbeatEnv(20, 40, async () => {
    const socket = createMockUavSocket();
    let deadReason = null;
    const stop = attachUavSocketHeartbeat(socket, {
      onDead: (reason) => {
        deadReason = reason;
      },
    });

    socket.readyState = WebSocket.OPEN;
    socket.emit('open');

    await new Promise((r) => setTimeout(r, 120));

    assert.equal(deadReason, 'pong_timeout');
    assert.equal(socket.readyState, WebSocket.CLOSED);

    stop();
  });
});

test('attachUavSocketHeartbeat clears pong wait on pong', async () => {
  await withHeartbeatEnv(100, 200, async () => {
    const socket = createMockUavSocket();
    let deadReason = null;
    const stop = attachUavSocketHeartbeat(socket, {
      onDead: (reason) => {
        deadReason = reason;
      },
    });

    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    socket.emit('pong');
    stop();
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(deadReason, null);
    assert.equal(socket.readyState, WebSocket.OPEN);
  });
});

test('awaiting pong does not kill early on next ping interval', async () => {
  // interval << pongTimeout: old logic would terminate at ~interval; new logic waits for pongTimer.
  await withHeartbeatEnv(30, 120, async () => {
    const socket = createMockUavSocket();
    let deadReason = null;
    const stop = attachUavSocketHeartbeat(socket, {
      onDead: (reason) => {
        deadReason = reason;
      },
    });

    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    assert.equal(socket.pingCount, 1);

    await new Promise((r) => setTimeout(r, 70));
    assert.equal(deadReason, null, 'must still be alive before pongTimeout');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.equal(socket.pingCount, 1, 'must not send another ping while awaiting pong');

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(deadReason, 'pong_timeout');
    assert.equal(socket.readyState, WebSocket.CLOSED);

    stop();
  });
});

test('pong arriving late but within timeout keeps connection and allows next ping', async () => {
  await withHeartbeatEnv(40, 150, async () => {
    const socket = createMockUavSocket();
    let deadReason = null;
    const stop = attachUavSocketHeartbeat(socket, {
      onDead: (reason) => {
        deadReason = reason;
      },
    });

    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    assert.equal(socket.pingCount, 1);

    await new Promise((r) => setTimeout(r, 70));
    assert.equal(socket.pingCount, 1);
    socket.emit('pong');

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(deadReason, null);
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.ok(socket.pingCount >= 2, 'should resume pinging after pong');

    stop();
  });
});
