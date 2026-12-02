const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { before, after, beforeEach, test, mock } = require('node:test');
const request = require('supertest');
const WebSocket = require('ws');
const { EventEmitter } = require('events');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uav-server-it-'));
process.env.APP_RUNTIME_DIR = runtimeDir;
process.env.LOG_LEVEL = 'silent';
process.env.AUTH_TOKEN = '';
process.env.SKIP_TASK_VIDEO_RECORDING = '1';
process.env.MEDIAMTX_ENABLED = '0';

const serverModule = require('../index');
const {
  ensureDir,
  sceneUavDir,
  sceneUavPcdPath,
  scenePreviewDir,
  scenePreviewPcdPath,
  sceneMappingPointcloudDir,
  sceneDir,
  sceneInspectTaskDir,
  sceneRouteDir,
  writeSceneMeta,
  sanitizeSceneKey,
} = require('../features/scene/sceneStorage');
const { registerRouteInManifest } = require('../features/library/libraryRoutes');

const MINIMAL_PCD = `VERSION .7
FIELDS x y z
SIZE 4 4 4
TYPE F F F
COUNT 1 1 1
WIDTH 1
HEIGHT 1
VIEWPOINT 0 0 0 1 0 0 0
POINTS 1
DATA ascii
0 0 0
`;

/** 1x1 transparent PNG */
const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function seedMissionScene(rawKey, displayName) {
  const key = sanitizeSceneKey(rawKey);
  await ensureDir(sceneUavDir(key));
  await fs.promises.writeFile(sceneUavPcdPath(key), MINIMAL_PCD, 'utf8');
  await writeSceneMeta(key, {
    displayName: displayName || `${key}.pcd`,
    mission: {
      available: true,
      origin: 'uav_wired_sync',
      syncedAt: new Date().toISOString(),
      uavKey: '127.0.0.1:0',
      pcdPath: `uav/${key}.pcd`,
    },
  });
}

async function seedPreviewPcd(rawKey) {
  const key = sanitizeSceneKey(rawKey);
  await ensureDir(scenePreviewDir(key));
  await fs.promises.writeFile(scenePreviewPcdPath(key), MINIMAL_PCD, 'utf8');
}

let http;

before(async () => {
  http = await serverModule.startServer({ host: '127.0.0.1', port: 0 });
});

after(async () => {
  await serverModule.stopServer();
  fs.rmSync(runtimeDir, { recursive: true, force: true });
});

beforeEach(() => {
  serverModule.__testHooks.resetInMemoryState();
});

test('GET /health returns available status', async () => {
  const resp = await request(http).get('/health');
  assert.equal(resp.status, 200);
  assert.equal(resp.body.available, true);
  assert.equal(resp.body.status, 'ok');
  assert.equal(resp.body.subsystems.disk.writable, true);
});

test('BLE status remains available when the sidecar is disabled', async () => {
  const status = await request(http).get('/uav/ble/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.ok, true);
  assert.equal(status.body.data.enabled, false);
  assert.deepEqual(status.body.data.devices, []);

  const scan = await request(http).post('/uav/ble/scan').send({});
  assert.equal(scan.status, 503);
  assert.equal(scan.body.error, 'sidecar_not_ready');
});

test('registerUav persists metadata and updates the endpoint for the same serial number', async () => {
  const serialNumber = 'UA-TEST-2407-008096-M';
  await serverModule.__testHooks.registerUav({
    id: 'UAV-BLE-REGISTER',
    serialNumber,
    ip: '127.0.0.1',
    port: '18096',
  });
  await serverModule.__testHooks.registerUav({
    id: 'UAV-BLE-UPDATED',
    serialNumber,
    ip: '127.0.0.1',
    port: '28096',
  });

  const stored = JSON.parse(await fs.promises.readFile(path.join(runtimeDir, 'uavs.json'), 'utf8'));
  const matching = stored.filter((item) => item.serialNumber === serialNumber);
  assert.equal(matching.length, 1);
  assert.deepEqual(matching[0], {
    serialNumber,
    id: 'UAV-BLE-UPDATED',
    ip: '127.0.0.1',
    port: '28096',
  });
});

test('registerUav rejects endpoint conflicts without replacing the first UAV', async () => {
  const firstSerial = 'UA-TEST-2407-008097-2';
  const secondSerial = 'UA-TEST-2407-008098-I';
  const endpoint = { ip: '127.0.0.1', port: '18097' };
  await serverModule.__testHooks.registerUav({
    id: 'UAV-BLE-FIRST',
    serialNumber: firstSerial,
    ...endpoint,
  });
  await assert.rejects(
    serverModule.__testHooks.registerUav({
      id: 'UAV-BLE-CONFLICT',
      serialNumber: secondSerial,
      ...endpoint,
    }),
    (error) => error && error.code === 'endpoint_in_use',
  );

  const stored = JSON.parse(await fs.promises.readFile(path.join(runtimeDir, 'uavs.json'), 'utf8'));
  const endpointOwners = stored.filter(
    (item) => item.ip === endpoint.ip && item.port === endpoint.port,
  );
  assert.equal(endpointOwners.length, 1);
  assert.equal(endpointOwners[0].serialNumber, firstSerial);
});

test('GET /health returns degraded when disk write fails', async () => {
  const originalWriteFile = fs.promises.writeFile.bind(fs.promises);
  const stub = mock.method(fs.promises, 'writeFile', async (target, ...args) => {
    if (String(target).includes('.healthcheck')) {
      throw new Error('disk_unavailable');
    }
    return originalWriteFile(target, ...args);
  });

  try {
    const resp = await request(http).get('/health');
    assert.equal(resp.status, 503);
    assert.equal(resp.body.available, false);
    assert.equal(resp.body.status, 'degraded');
    assert.equal(resp.body.subsystems.disk.writable, false);
  } finally {
    stub.mock.restore();
  }
});

test('POST /uav/inspect forwards inspect command to mocked UAV ws', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const sent = [];
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-001', serialNumber: 'UA-TEST-2407-008071-K', ip: '127.0.0.1', port: '8071' },
    mockSocket,
    'success',
  );

  const payload = {
    ip: '127.0.0.1',
    port: '8071',
    scene_name: 'Scene-A',
    route_name: 'Route-A',
    exec_time: 'now',
  };

  const resp = await request(http).post('/uav/inspect').send(payload);
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  const inspectTaskId = String(resp.body.data.taskId || '');
  assert.equal(inspectTaskId.startsWith('TASK_INSPECT_'), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'cmd_inspect');
  assert.equal(sent[0].taskId, inspectTaskId);
});

test('POST /uav/start-mapping forwards mapping command with record flag', async () => {
  const sent = [];
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-002', serialNumber: 'UA-TEST-2407-008072-0', ip: '127.0.0.1', port: '8072' },
    mockSocket,
    'success',
  );

  const resp = await request(http).post('/uav/start-mapping').send({
    ip: '127.0.0.1',
    port: '8072',
    mapName: 'Map-A',
    record: true,
  });
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  assert.equal(typeof resp.body.data.mappingTaskId, 'string');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'cmd_mapping');
  assert.equal(sent[0].data.map_name, 'map-a');
  assert.equal(sent[0].data.record, true);

  const mappingTaskId = String(resp.body.data.mappingTaskId || '');
  const wrongInspectDir = path.join(runtimeDir, 'scene', 'map-a', 'inspect-result', mappingTaskId);
  assert.equal(fs.existsSync(wrongInspectDir), false);
});

test('POST /uav/start-mapping rejects an active inspect task on the same UAV', async () => {
  await seedMissionScene('inspect-blocks-mapping', 'Inspect Blocks Mapping');
  const sent = [];
  const endpoint = {
    id: 'UAV-MUTEX-INSPECT',
    serialNumber: 'UA-TEST-2407-008088-3',
    ip: '127.0.0.1',
    port: '8081',
  };
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };
  serverModule.__testHooks.setMockUavConnection(endpoint, mockSocket, 'success');

  const inspectResp = await request(http).post('/uav/inspect').send({
    ip: endpoint.ip,
    port: endpoint.port,
    scene_name: 'inspect-blocks-mapping',
    route_name: 'Route-Mutex',
    exec_time: 'now',
  });
  assert.equal(inspectResp.status, 200);

  const mappingResp = await request(http).post('/uav/start-mapping').send({
    ip: endpoint.ip,
    port: endpoint.port,
    mapName: 'mapping-rejected-by-inspect',
  });
  assert.equal(mappingResp.status, 409);
  assert.equal(mappingResp.body.ok, false);
  assert.equal(mappingResp.body.error, 'uav_busy');
  assert.equal(mappingResp.body.data.reason, 'inspect');
  assert.equal(mappingResp.body.data.taskId, inspectResp.body.data.taskId);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'cmd_inspect');
});

test('POST /uav/inspect rejects an active mapping task on the same UAV', async () => {
  await seedMissionScene('mapping-blocks-inspect', 'Mapping Blocks Inspect');
  const sent = [];
  const endpoint = {
    id: 'UAV-MUTEX-MAPPING',
    serialNumber: 'UA-TEST-2407-008089-J',
    ip: '127.0.0.1',
    port: '8082',
  };
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };
  serverModule.__testHooks.setMockUavConnection(endpoint, mockSocket, 'success');

  const mappingResp = await request(http).post('/uav/start-mapping').send({
    ip: endpoint.ip,
    port: endpoint.port,
    mapName: 'mapping-blocks-inspect-task',
  });
  assert.equal(mappingResp.status, 200);

  const inspectResp = await request(http).post('/uav/inspect').send({
    ip: endpoint.ip,
    port: endpoint.port,
    scene_name: 'mapping-blocks-inspect',
    route_name: 'Route-Mutex',
    exec_time: 'now',
  });
  assert.equal(inspectResp.status, 409);
  assert.equal(inspectResp.body.ok, false);
  assert.equal(inspectResp.body.error, 'uav_busy');
  assert.equal(inspectResp.body.data.reason, 'mapping');
  assert.equal(inspectResp.body.data.taskId, mappingResp.body.data.mappingTaskId);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'cmd_mapping');
});

test('GET /uav/mapping/check-name reports exists when scene directory exists (mission-only)', async () => {
  await seedMissionScene('6f-1', '6f-1.pcd');
  const resp = await request(http).get('/uav/mapping/check-name').query({ mapName: '6f-1' });
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  assert.equal(resp.body.data.sceneKey, '6f-1');
  assert.equal(resp.body.data.exists, true);
});

test('GET /uav/mapping/check-name reports not exists for unknown scene', async () => {
  const resp = await request(http).get('/uav/mapping/check-name').query({ mapName: 'brand-new-map-xyz' });
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  assert.equal(resp.body.data.exists, false);
});

test('POST /uav/start-mapping rejects map name when scene directory already exists', async () => {
  await seedMissionScene('6f-1', '6f-1.pcd');
  const sent = [];
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };
  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-DUP-MAP', serialNumber: 'UA-TEST-2407-008099-Y', ip: '127.0.0.1', port: '8099' },
    mockSocket,
    'success',
  );

  const resp = await request(http).post('/uav/start-mapping').send({
    ip: '127.0.0.1',
    port: '8099',
    mapName: '6f-1',
  });
  assert.equal(resp.status, 400);
  assert.equal(resp.body.ok, false);
  assert.equal(resp.body.error, 'map_name_duplicate');
  assert.equal(resp.body.data.sceneKey, '6f-1');
  assert.equal(sent.length, 0);
});

test('GET /uav/task-video returns connecting record after inspect command', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-INSPECT-VIDEO', serialNumber: 'UA-TEST-2407-008076-S', ip: '127.0.0.1', port: '8076' },
    mockSocket,
    'success',
  );

  const inspectResp = await request(http).post('/uav/inspect').send({
    ip: '127.0.0.1',
    port: '8076',
    scene_name: 'Scene-A',
    route_name: 'Route-A',
    exec_time: 'now',
  });
  assert.equal(inspectResp.status, 200);
  assert.equal(inspectResp.body.ok, true);
  const inspectTaskId = String(inspectResp.body.data.taskId || '');
  assert.equal(inspectTaskId.startsWith('TASK_INSPECT_'), true);

  const taskResp = await request(http).get('/uav/task-video').query({
    ip: '127.0.0.1',
    port: '8076',
    taskId: inspectTaskId,
  });
  assert.equal(taskResp.status, 200);
  assert.equal(taskResp.body.ok, true);
  assert.equal(taskResp.body.data.taskId, inspectTaskId);
  assert.equal(taskResp.body.data.status, 'connecting');
  assert.equal(taskResp.body.data.streamStatus, 'connecting');
  assert.equal(taskResp.body.data.rtspUrl, 'rtsp://127.0.0.1:8554/video');
  assert.equal(
    taskResp.body.data.URL,
    'http://localhost:8889/uav_UA-TEST-2407-008076-S/whep',
  );
});

test('GET /uav/task-video returns connecting record after start-mapping', async () => {
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-MAPPING-VIDEO', serialNumber: 'UA-TEST-2407-008077-8', ip: '127.0.0.1', port: '8077' },
    mockSocket,
    'success',
  );

  const mappingResp = await request(http).post('/uav/start-mapping').send({
    ip: '127.0.0.1',
    port: '8077',
    mapName: 'Map-Video-Test',
  });
  assert.equal(mappingResp.status, 200);
  assert.equal(mappingResp.body.ok, true);
  const mappingTaskId = String(mappingResp.body.data.mappingTaskId || '');
  assert.equal(mappingTaskId.startsWith('TASK_MAPPING_'), true);

  const taskResp = await request(http).get('/uav/task-video').query({
    ip: '127.0.0.1',
    port: '8077',
    taskId: mappingTaskId,
  });
  assert.equal(taskResp.status, 200);
  assert.equal(taskResp.body.ok, true);
  assert.equal(taskResp.body.data.taskId, mappingTaskId);
  assert.equal(taskResp.body.data.status, 'connecting');
  assert.equal(taskResp.body.data.streamStatus, 'connecting');
  assert.equal(taskResp.body.data.rtspUrl, 'rtsp://127.0.0.1:8554/video');
  assert.equal(
    taskResp.body.data.URL,
    'http://localhost:8889/uav_UA-TEST-2407-008077-8/whep',
  );
});

test('Flight log: POST /uav/inspect records cmd_sent event', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-LOG-001', serialNumber: 'UA-TEST-2407-008073-G', ip: '127.0.0.1', port: '8073' },
    mockSocket,
    'success',
  );

  const payload = {
    ip: '127.0.0.1',
    port: '8073',
    scene_name: 'Scene-A',
    route_name: 'Route-A',
    exec_time: 'now',
  };

  const resp = await request(http).post('/uav/inspect').send(payload);
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  const inspectTaskId = String(resp.body.data.taskId || '');
  assert.equal(inspectTaskId.startsWith('TASK_INSPECT_'), true);

  const flogResp = await request(http).get('/uav/flight-log').query({
    ip: '127.0.0.1',
    port: '8073',
    types: 'cmd_sent',
    limit: 20,
  });
  assert.equal(flogResp.status, 200);
  assert.equal(flogResp.body.ok, true);

  const events = flogResp.body?.data?.events;
  assert.equal(Array.isArray(events), true);
  assert.equal(
    events.some((e) => e?.type === 'cmd_sent' && e?.payload?.cmdType === 'cmd_inspect' && e?.taskId === inspectTaskId),
    true,
  );
});

test('Flight log: major_only records uav_state_change only on major diff', async () => {
  const { attachUavMessageHandlers } = require('../features/uav/robotStateHandler');

  const uavSocket = new EventEmitter();
  uavSocket.readyState = WebSocket.OPEN;

  const meta = { serialNumber: 'UA-TEST-2407-008074-W', ip: '127.0.0.1', port: '8074' };
  serverModule.__testHooks.setMockUavConnection(meta, uavSocket, 'success');
  attachUavMessageHandlers(uavSocket, meta, () => {});

  const ts1 = new Date('2026-05-07T10:00:00.000Z').toISOString();
  uavSocket.emit(
    'message',
    JSON.stringify({
      type: 'robot_state',
      data: {
        battery: 90,
        loc_mode: 'GPS',
        flight_mode: 'manual',
        mission_state: 'no_mission',
        in_record: true,
        in_mapping: false,
        low_battery_mode: 'return',
        light_intensity: 1,
        timestamp: ts1,
      },
    }),
  );

  const ts2 = new Date('2026-05-07T10:00:01.000Z').toISOString();
  // 只变更非 major 字段（battery/或 timestamp），major_only 不应新增事件
  uavSocket.emit(
    'message',
    JSON.stringify({
      type: 'robot_state',
      data: {
        battery: 80,
        loc_mode: 'GPS',
        flight_mode: 'manual',
        mission_state: 'no_mission',
        in_record: true,
        in_mapping: false,
        low_battery_mode: 'return',
        light_intensity: 1,
        timestamp: ts2,
      },
    }),
  );

  const flogResp = await request(http).get('/uav/flight-log').query({
    ip: '127.0.0.1',
    port: '8074',
    types: 'uav_state_change',
    limit: 20,
  });
  assert.equal(flogResp.status, 200);
  assert.equal(flogResp.body.ok, true);

  const events = flogResp.body?.data?.events;
  assert.equal(Array.isArray(events), true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'uav_state_change');
  assert.equal(events[0]?.payload?.next?.mission_state, 'no_mission');
});

test('Flight log: inspect_result records inspect_result event', async () => {
  const { attachUavMessageHandlers } = require('../features/uav/robotStateHandler');

  const uavSocket = new EventEmitter();
  uavSocket.readyState = WebSocket.OPEN;

  const meta = { serialNumber: 'UA-TEST-2407-008075-C', ip: '127.0.0.1', port: '8075' };
  serverModule.__testHooks.setMockUavConnection(meta, uavSocket, 'success');
  attachUavMessageHandlers(uavSocket, meta, () => {});

  uavSocket.emit(
    'message',
    JSON.stringify({
      type: 'inspect_result',
      data: {
        taskId: 'TASK_INSPECT_ABC123',
        process: 'success',
        timestamp: '2026-05-07T10:01:00.000Z',
      },
    }),
  );

  const flogResp = await request(http).get('/uav/flight-log').query({
    ip: '127.0.0.1',
    port: '8075',
    types: 'inspect_result',
    limit: 20,
  });
  assert.equal(flogResp.status, 200);
  assert.equal(flogResp.body.ok, true);

  const events = flogResp.body?.data?.events;
  assert.equal(Array.isArray(events), true);
  assert.equal(events.length >= 1, true);
  assert.equal(events.some((e) => e?.type === 'inspect_result' && e?.payload?.inspectTaskId === 'TASK_INSPECT_ABC123'), true);
});

test('Flight log: mapping_result records mapping_result event', async () => {
  const { attachUavMessageHandlers } = require('../features/uav/robotStateHandler');

  const uavSocket = new EventEmitter();
  uavSocket.readyState = WebSocket.OPEN;

  const meta = { serialNumber: 'UA-TEST-2407-008078-O', ip: '127.0.0.1', port: '8078' };
  serverModule.__testHooks.setMockUavConnection(meta, uavSocket, 'success');
  attachUavMessageHandlers(uavSocket, meta, () => {});

  uavSocket.emit(
    'message',
    JSON.stringify({
      type: 'mapping_result',
      data: {
        taskId: 'TASK_MAPPING_ABC123',
        process: 'success',
        timestamp: '2026-05-07T10:02:00.000Z',
      },
    }),
  );

  const flogResp = await request(http).get('/uav/flight-log').query({
    ip: '127.0.0.1',
    port: '8078',
    types: 'mapping_result',
    limit: 20,
  });
  assert.equal(flogResp.status, 200);
  assert.equal(flogResp.body.ok, true);

  const events = flogResp.body?.data?.events;
  assert.equal(Array.isArray(events), true);
  assert.equal(events.length >= 1, true);
  assert.equal(events.some((e) => e?.type === 'mapping_result' && e?.payload?.mappingTaskId === 'TASK_MAPPING_ABC123'), true);
});

async function setupMappingTaskActive(meta, mapName = 'Map-E2E') {
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };
  serverModule.__testHooks.setMockUavConnection(meta, mockSocket, 'success');

  const startResp = await request(http).post('/uav/start-mapping').send({
    ip: meta.ip,
    port: meta.port,
    mapName,
  });
  assert.equal(startResp.status, 200);
  assert.equal(startResp.body.ok, true);
  const mappingTaskId = String(startResp.body.data.mappingTaskId || '');
  assert.equal(mappingTaskId.startsWith('TASK_MAPPING_'), true);

  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'command_ack',
    data: {
      ip: meta.ip,
      cmdType: 'cmd_mapping',
      taskId: mappingTaskId,
      ok: true,
      reason: null,
      receivedAt: new Date().toISOString(),
    },
  });

  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'robot_state',
    data: {
      battery: 90,
      loc_mode: 'Lidar',
      flight_mode: 'auto',
      mission_state: 'mapping',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    },
  });

  const historyResp = await request(http).get('/uav/mapping/history').query({
    ip: meta.ip,
    port: meta.port,
  });
  assert.equal(historyResp.body.data?.status, 'active');

  return mappingTaskId;
}

async function setupInspectTaskActive(meta) {
  await seedMissionScene('scene-a', 'Scene-A');
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };
  serverModule.__testHooks.setMockUavConnection(meta, mockSocket, 'success');

  const resp = await request(http).post('/uav/inspect').send({
    ip: meta.ip,
    port: meta.port,
    scene_name: 'Scene-A',
    route_name: 'Route-A',
    exec_time: 'now',
  });
  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  const inspectTaskId = String(resp.body.data.taskId || '');
  assert.equal(inspectTaskId.startsWith('TASK_INSPECT_'), true);

  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'command_ack',
    data: {
      ip: meta.ip,
      cmdType: 'cmd_inspect',
      taskId: inspectTaskId,
      ok: true,
      reason: null,
      receivedAt: new Date().toISOString(),
    },
  });

  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'robot_state',
    data: {
      battery: 90,
      loc_mode: 'Lidar',
      flight_mode: 'auto',
      mission_state: 'inspecting',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    },
  });

  const tasksResp = await request(http).get('/uav/inspect-tasks').query({
    ip: meta.ip,
    port: meta.port,
    limit: 5,
  });
  assert.equal(tasksResp.body.data.tasks[0]?.status, 'active');

  return inspectTaskId;
}

function emitRobotStateNoMission(meta) {
  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'robot_state',
    data: {
      battery: 88,
      loc_mode: 'Lidar',
      flight_mode: 'manual',
      mission_state: 'no_mission',
      in_record: false,
      in_mapping: false,
      timestamp: new Date().toISOString(),
    },
  });
}

test('active mapping task waits on no_mission then fails after stop timeout without mapping_result', async () => {
  serverModule.__testHooks.setTaskStopTimeoutMs(80);
  try {
    const meta = { id: 'UAV-MAP-NOMISS', serialNumber: 'UA-TEST-2407-008093-A', ip: '127.0.0.1', port: '8093' };
    const mappingTaskId = await setupMappingTaskActive(meta, 'Map-NoMission');

    emitRobotStateNoMission(meta);

    const endingResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(endingResp.body.data?.status, 'ending');
    assert.equal(endingResp.body.data?.mappingTaskId, mappingTaskId);

    await new Promise((resolve) => setTimeout(resolve, 120));

    const historyResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(historyResp.body.data, null);

    const flogResp = await request(http).get('/uav/flight-log').query({
      ip: meta.ip,
      port: meta.port,
      types: 'task_failed,task_status_changed',
      limit: 50,
    });
    const events = flogResp.body?.data?.events || [];
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === mappingTaskId &&
          e?.payload?.fromStatus === 'active' &&
          e?.payload?.toStatus === 'ending' &&
          e?.payload?.reason === 'robot_state_no_mission',
      ),
      true,
    );
    assert.equal(
      events.some(
        (e) => e?.type === 'task_failed' && e?.taskId === mappingTaskId && e?.payload?.code === 'mapping_stop_timeout',
      ),
      true,
    );
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === mappingTaskId &&
          e?.payload?.fromStatus === 'ending' &&
          e?.payload?.toStatus === 'failed',
      ),
      true,
    );
  } finally {
    serverModule.__testHooks.clearTaskStopTimeoutOverride();
  }
});

test('active mapping task succeeds when mapping_result arrives after no_mission', async () => {
  serverModule.__testHooks.setTaskStopTimeoutMs(500);
  try {
    const meta = { id: 'UAV-MAP-LATE-RESULT', serialNumber: 'UA-TEST-2407-008100-L', ip: '127.0.0.1', port: '8100' };
    const mappingTaskId = await setupMappingTaskActive(meta, 'Map-LateResult');
    await seedPreviewPcd('Map-LateResult');

    emitRobotStateNoMission(meta);

    const endingResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(endingResp.body.data?.status, 'ending');

    serverModule.__testHooks.emitUavMessage(meta, {
      type: 'mapping_result',
      data: {
        ip: meta.ip,
        taskId: mappingTaskId,
        process: 'success',
        timestamp: new Date().toISOString(),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const historyResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(historyResp.body.data, null);

    const flogResp = await request(http).get('/uav/flight-log').query({
      ip: meta.ip,
      port: meta.port,
      types: 'task_status_changed,mapping_result',
      limit: 50,
    });
    const events = flogResp.body?.data?.events || [];
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === mappingTaskId &&
          e?.payload?.fromStatus === 'ending' &&
          e?.payload?.toStatus === 'succeeded',
      ),
      true,
    );
    assert.equal(
      events.some((e) => e?.type === 'mapping_result' && e?.taskId === mappingTaskId),
      true,
    );
  } finally {
    serverModule.__testHooks.clearTaskStopTimeoutOverride();
  }
});

test('active inspect task waits on no_mission then fails after stop timeout without inspect_result', async () => {
  serverModule.__testHooks.setTaskStopTimeoutMs(80);
  try {
    const meta = { id: 'UAV-INS-NOMISS', serialNumber: 'UA-TEST-2407-008094-Q', ip: '127.0.0.1', port: '8094' };
    const inspectTaskId = await setupInspectTaskActive(meta);

    emitRobotStateNoMission(meta);

    let tasksResp = await request(http).get('/uav/inspect-tasks').query({
      ip: meta.ip,
      port: meta.port,
      limit: 5,
    });
    let task = tasksResp.body.data.tasks.find((t) => t.inspectTaskId === inspectTaskId);
    assert.equal(task?.status, 'ending');

    await new Promise((resolve) => setTimeout(resolve, 120));

    tasksResp = await request(http).get('/uav/inspect-tasks').query({
      ip: meta.ip,
      port: meta.port,
      limit: 5,
    });
    task = tasksResp.body.data.tasks.find((t) => t.inspectTaskId === inspectTaskId);
    assert.equal(task?.status, 'failed');

    const flogResp = await request(http).get('/uav/flight-log').query({
      ip: meta.ip,
      port: meta.port,
      types: 'task_failed,task_status_changed',
      limit: 50,
    });
    const events = flogResp.body?.data?.events || [];
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === inspectTaskId &&
          e?.payload?.fromStatus === 'active' &&
          e?.payload?.toStatus === 'ending' &&
          e?.payload?.reason === 'robot_state_no_mission',
      ),
      true,
    );
    assert.equal(
      events.some(
        (e) => e?.type === 'task_failed' && e?.taskId === inspectTaskId && e?.payload?.code === 'inspect_stop_timeout',
      ),
      true,
    );
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === inspectTaskId &&
          e?.payload?.fromStatus === 'ending' &&
          e?.payload?.toStatus === 'failed',
      ),
      true,
    );
  } finally {
    serverModule.__testHooks.clearTaskStopTimeoutOverride();
  }
});

test('sent inspect task is not finished by robot_state no_mission before active', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const meta = { id: 'UAV-INS-SENT', serialNumber: 'UA-TEST-2407-008095-6', ip: '127.0.0.1', port: '8095' };
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send() {},
  };
  serverModule.__testHooks.setMockUavConnection(meta, mockSocket, 'success');

  const resp = await request(http).post('/uav/inspect').send({
    ip: meta.ip,
    port: meta.port,
    scene_name: 'Scene-A',
    route_name: 'Route-A',
    exec_time: 'now',
  });
  assert.equal(resp.status, 200);
  const inspectTaskId = String(resp.body.data.taskId || '');
  assert.equal(inspectTaskId.startsWith('TASK_INSPECT_'), true);

  serverModule.__testHooks.emitUavMessage(meta, {
    type: 'command_ack',
    data: {
      ip: meta.ip,
      cmdType: 'cmd_inspect',
      taskId: inspectTaskId,
      ok: true,
      reason: null,
      receivedAt: new Date().toISOString(),
    },
  });

  emitRobotStateNoMission(meta);

  const tasksResp = await request(http).get('/uav/inspect-tasks').query({
    ip: meta.ip,
    port: meta.port,
    limit: 5,
  });
  const task = tasksResp.body.data.tasks.find((t) => t.inspectTaskId === inspectTaskId);
  assert.equal(task?.status, 'acknowledged');
});

test('mapping e2e: end-mapping ack without mapping_result times out to failed', async () => {
  serverModule.__testHooks.setTaskStopTimeoutMs(80);
  try {
    const meta = { id: 'UAV-MAP-TIMEOUT', serialNumber: 'UA-TEST-2407-008091-E', ip: '127.0.0.1', port: '8091' };
    const mappingTaskId = await setupMappingTaskActive(meta, 'Map-Timeout');

    const endResp = await request(http).post('/uav/end-mapping').send({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(endResp.status, 200);
    assert.equal(endResp.body.data.status, 'active');

    serverModule.__testHooks.emitUavMessage(meta, {
      type: 'command_ack',
      data: {
        ip: meta.ip,
        cmdType: 'cmd_end_mapping',
        taskId: mappingTaskId,
        ok: true,
        reason: null,
        receivedAt: new Date().toISOString(),
      },
    });

    const endingResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(endingResp.body.data?.status, 'ending');

    await new Promise((resolve) => setTimeout(resolve, 120));

    const afterTimeoutResp = await request(http).get('/uav/mapping/history').query({
      ip: meta.ip,
      port: meta.port,
    });
    assert.equal(afterTimeoutResp.body.data, null);

    const flogResp = await request(http).get('/uav/flight-log').query({
      ip: meta.ip,
      port: meta.port,
      types: 'task_failed,task_status_changed',
      limit: 50,
    });
    assert.equal(flogResp.status, 200);
    const events = flogResp.body?.data?.events || [];
    assert.equal(
      events.some((e) => e?.type === 'task_failed' && e?.payload?.code === 'mapping_stop_timeout' && e?.taskId === mappingTaskId),
      true,
    );
    assert.equal(
      events.some(
        (e) =>
          e?.type === 'task_status_changed' &&
          e?.taskId === mappingTaskId &&
          e?.payload?.fromStatus === 'ending' &&
          e?.payload?.toStatus === 'failed',
      ),
      true,
    );
  } finally {
    serverModule.__testHooks.clearTaskStopTimeoutOverride();
  }
});

test('mapping e2e: duplicate mapping_result does not repeat finish side effects', async () => {
  const meta = { id: 'UAV-MAP-IDEMP', serialNumber: 'UA-TEST-2407-008092-U', ip: '127.0.0.1', port: '8092' };
  const mappingTaskId = await setupMappingTaskActive(meta, 'Map-Idempotent');
  await seedPreviewPcd('Map-Idempotent');

  const mappingResultMsg = {
    type: 'mapping_result',
    data: {
      ip: meta.ip,
      taskId: mappingTaskId,
      process: 'success',
      timestamp: '2026-05-07T10:03:00.000Z',
    },
  };

  serverModule.__testHooks.emitUavMessage(meta, mappingResultMsg);
  await new Promise((resolve) => setTimeout(resolve, 200));

  const historyResp = await request(http).get('/uav/mapping/history').query({
    ip: meta.ip,
    port: meta.port,
  });
  assert.equal(historyResp.body.data, null);

  const flogAfterFirst = await request(http).get('/uav/flight-log').query({
    ip: meta.ip,
    port: meta.port,
    types: 'task_status_changed,task_failed',
    limit: 50,
  });
  const eventsAfterFirst = flogAfterFirst.body?.data?.events || [];
  const finishedOnce = eventsAfterFirst.filter(
    (e) => e?.taskId === mappingTaskId && e?.payload?.toStatus === 'succeeded',
  );
  assert.equal(finishedOnce.length, 1);
  assert.equal(
    eventsAfterFirst.some((e) => e?.type === 'task_failed' && e?.taskId === mappingTaskId),
    false,
  );

  serverModule.__testHooks.emitUavMessage(meta, mappingResultMsg);
  await new Promise((resolve) => setTimeout(resolve, 200));

  const flogAfterSecond = await request(http).get('/uav/flight-log').query({
    ip: meta.ip,
    port: meta.port,
    types: 'task_status_changed,task_failed',
    limit: 50,
  });
  const eventsAfterSecond = flogAfterSecond.body?.data?.events || [];
  const finishedTwice = eventsAfterSecond.filter(
    (e) => e?.taskId === mappingTaskId && e?.payload?.toStatus === 'succeeded',
  );
  assert.equal(finishedTwice.length, 1);
  assert.equal(
    eventsAfterSecond.some((e) => e?.type === 'task_failed' && e?.taskId === mappingTaskId),
    false,
  );

  const historyAfterDup = await request(http).get('/uav/mapping/history').query({
    ip: meta.ip,
    port: meta.port,
  });
  assert.equal(historyAfterDup.body.data, null);
});

test('POST /library/upload rejects route bypass without trajectory preview', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const routeJson = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    scene: { sceneKey: 'scene-a', sceneName: 'Scene-A' },
    waypoints: [{ x: 1, y: 2, z: 3 }],
  }), 'utf-8');
  const resp = await request(http)
    .post('/library/upload')
    .field('kind', 'route')
    .attach('file', routeJson, { filename: 'route.route.json', contentType: 'application/json' });

  assert.equal(resp.status, 409);
  assert.equal(resp.body.ok, false);
  assert.equal(resp.body.error, 'trajectory_preview_required');
});

test('gps route upload can be inspected and pushed without a mission point cloud or trajectory', async () => {
  const fileName = 'gps_demo_loop_2026-12-02_120000.route.json';
  const routeJson = Buffer.from(JSON.stringify({
    routeType: 'gps',
    coordinateFrame: 'WGS84',
    altitudeReference: 'ellipsoid',
    scene: { sceneKey: 'gps_demo', sceneName: '园区' },
    routeName: 'loop',
    createdAt: '2026-12-02T04:00:00.000Z',
    waypoints: [
      { id: 1, x: 121.47, y: 31.23, z: 16, time: 0, photo: false, type: 'cro', vel: 2, gimbal: 0 },
      { id: 2, x: 121.48, y: 31.24, z: 18, yaw: 10, time: 1, photo: true, type: 'ins', vel: 2, gimbal: -20 },
    ],
  }), 'utf8');
  const uploaded = await request(http)
    .post('/library/upload')
    .field('kind', 'route')
    .attach('file', routeJson, { filename: fileName, contentType: 'application/json' });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.body.ok, true);
  assert.equal(uploaded.body.data.name, fileName);

  const listed = await request(http).get('/library/assets').query({ kind: 'route', sceneKey: 'gps_demo' });
  assert.equal(listed.body.data.some((asset) => asset.name === fileName && asset.routeType === 'gps'), true);

  const sent = [];
  const mockSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sent.push(JSON.parse(payload));
    },
  };
  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-GPS-001', serialNumber: 'UA-TEST-2407-008071-K', ip: '127.0.0.1', port: '8091' },
    mockSocket,
    'success',
  );

  const pushed = await request(http).post('/uav/gps-route-file').send({
    ip: '127.0.0.1',
    port: '8091',
    route_name: fileName,
    scene_name: '园区',
  });
  assert.equal(pushed.status, 200);
  assert.equal(sent[0].type, 'gps_route_file');
  assert.equal(sent[0].taskId.startsWith('TASK_GPSROUTE_'), true);
  assert.equal(sent[0].data.route.routeType, 'gps');
  assert.equal(sent[0].data.route.coordinateFrame, 'WGS84');
  assert.equal(sent[0].data.route.waypoints[0].x, 121.47);
  assert.equal(sent[0].data.name, fileName);

  const inspect = await request(http).post('/uav/inspect').send({
    ip: '127.0.0.1',
    port: '8091',
    scene_name: '园区',
    route_name: fileName,
    exec_time: '2026/12/2 08:00',
  });
  assert.equal(inspect.status, 200);
  assert.equal(inspect.body.data.taskId.startsWith('TASK_INSPECT_'), true);
  assert.equal(sent[1].type, 'cmd_inspect');
  assert.equal(sent[1].data.route_name, fileName);
});

test('gps route upload keeps a UTF-8 Chinese filename sent the way browsers do', async () => {
  const fileName = '园区东门_loop_2026-12-02_150034.route.json';
  const routeJson = Buffer.from(JSON.stringify({
    routeType: 'gps',
    coordinateFrame: 'WGS84',
    altitudeReference: 'ellipsoid',
    scene: { sceneKey: '园区东门', sceneName: '园区东门' },
    routeName: 'loop',
    createdAt: '2026-12-02T07:00:34.280Z',
    waypoints: [
      { id: 1, x: 116.39421, y: 39.908332, z: 80, time: 3, photo: false, type: 'ins', vel: 1, gimbal: 0 },
      { id: 2, x: 116.394564, y: 39.90834, z: 80, time: 3, photo: false, type: 'ins', vel: 1, gimbal: 0 },
    ],
  }), 'utf8');
  const boundary = '----ChineseFilenameBoundary';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nroute\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="`,
      'utf8',
    ),
    Buffer.from(fileName, 'utf8'),
    Buffer.from('"\r\nContent-Type: application/json\r\n\r\n', 'utf8'),
    routeJson,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  const uploaded = await request(http)
    .post('/library/upload')
    .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
    .send(body);
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.equal(uploaded.body.ok, true);
  assert.equal(uploaded.body.data.name, fileName);

  const listed = await request(http).get('/library/assets').query({ kind: 'route', sceneKey: '园区东门' });
  assert.equal(listed.body.data.some((asset) => asset.name === fileName && asset.sceneKey === '园区东门'), true);
});

test('POST /uav/trajectory-file sends stored trajectory only to target UAV socket', async () => {
  await seedMissionScene('scene-a', 'Scene-A');
  const sentTarget = [];
  const sentOther = [];
  const targetSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sentTarget.push(JSON.parse(payload));
    },
  };
  const otherSocket = {
    readyState: WebSocket.OPEN,
    send(payload) {
      sentOther.push(JSON.parse(payload));
    },
  };

  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-ROUTE-001', serialNumber: 'UA-TEST-2407-008088-3', ip: '127.0.0.1', port: '8088' },
    targetSocket,
    'success',
  );
  serverModule.__testHooks.setMockUavConnection(
    { id: 'UAV-ROUTE-002', serialNumber: 'UA-TEST-2407-008089-J', ip: '127.0.0.1', port: '8089' },
    otherSocket,
    'success',
  );

  const routePayload = {
    scene: { sceneKey: 'scene-a', sceneName: 'Scene-A' },
    routeName: 'route_a',
    waypoints: [
      { id: 1, x: 1, y: 2, z: 3, yaw: 0, time: 3, photo: false },
      { id: 2, x: 2, y: 3, z: 4, yaw: 0, time: 3, photo: false },
    ],
  };
  const routeName = 'scene-a_route-a_2026-08-27_152200.route.json';
  const trajectoryName = 'scene-a_route-a_2026-08-27_152200.trajectory.json';
  const routeDir = sceneRouteDir('scene-a');
  await ensureDir(routeDir);
  const routePath = path.join(routeDir, routeName);
  await fs.promises.writeFile(routePath, JSON.stringify(routePayload), 'utf8');
  await fs.promises.writeFile(
    path.join(routeDir, trajectoryName),
    JSON.stringify({
      format: 'tkfly_trajectory_coefficients_json',
      version: 1,
      trajectories: [],
    }),
    'utf8',
  );
  await fs.promises.writeFile(
    path.join(routeDir, 'scene-a_route-a_2026-08-27_152200.collision_report.json'),
    '{}',
    'utf8',
  );
  await fs.promises.writeFile(
    path.join(routeDir, 'scene-a_route-a_2026-08-27_152200.planner.json'),
    '{}',
    'utf8',
  );
  const registered = await registerRouteInManifest({
    sceneKey: 'scene-a',
    fileName: routeName,
    filePath: routePath,
    source: 'test',
  });

  const resp = await request(http)
    .post('/uav/trajectory-file')
    .send({
      ip: '127.0.0.1',
      port: '8088',
      route_name: routeName,
      scene_name: 'scene-a',
    });

  assert.equal(resp.status, 200);
  assert.equal(resp.body.ok, true);
  assert.equal(sentTarget.length >= 1, true);
  assert.equal(sentOther.length, 0);
  const trajectoryMsg = sentTarget.find((msg) => msg && msg.type === 'trajectory_file');
  assert.equal(Boolean(trajectoryMsg), true);
  assert.equal(trajectoryMsg.data.name, trajectoryName);
  assert.equal(trajectoryMsg.data.routeName, routeName);
  assert.equal(trajectoryMsg.data.ip, '127.0.0.1');
  assert.equal(typeof trajectoryMsg.taskId, 'string');
  assert.equal(trajectoryMsg.taskId.startsWith('TASK_TRAJECTORY_'), true);
  assert.equal(resp.body.data.taskId, trajectoryMsg.taskId);
  assert.equal(trajectoryMsg.data.trajectory.format, 'tkfly_trajectory_coefficients_json');

  const deleted = await request(http).delete(`/library/assets/${registered.id}`);
  assert.equal(deleted.status, 200);
  for (const name of [
    routeName,
    trajectoryName,
    'scene-a_route-a_2026-08-27_152200.collision_report.json',
    'scene-a_route-a_2026-08-27_152200.planner.json',
  ]) {
    assert.equal(fs.existsSync(path.join(routeDir, name)), false);
  }
});

test('pointcloud chunk without active mapping/inspect task does not create ip-based scene folder', async () => {
  const meta = { id: 'UAV-PCD-ORPHAN', serialNumber: 'UA-TEST-2407-008080-J', ip: '192.168.31.200', port: '8080' };
  serverModule.__testHooks.setMockUavConnection(meta, { readyState: WebSocket.OPEN, send() {} }, 'success');

  const orphanInspectTaskId = 'TASK_INSPECT_ORPHAN_NO_SCENE';
  await serverModule.__testHooks.simulatePointcloudChunk(meta, {
    taskId: orphanInspectTaskId,
    chunkIndex: 0,
    buffer: Buffer.from(MINIMAL_PCD),
  });

  const ipSceneKey = sanitizeSceneKey('192.168.31.200:8080');
  const ipSceneDir = sceneDir(ipSceneKey);
  const chunkDir = sceneMappingPointcloudDir(ipSceneKey);
  assert.equal(fs.existsSync(ipSceneDir), false, 'should not create scene dir named by uav ip:port');
  assert.equal(fs.existsSync(chunkDir), false, 'should not create mapping-pointcloud chunks without active task');
});

test('GET /uav/inspect/:taskId/album lists and streams PNG photos', async () => {
  const sceneKey = 'album-scene';
  const taskId = 'TASK_INSPECT_ALBUM1';
  const taskDir = sceneInspectTaskDir(sceneKey, taskId);
  const albumDir = path.join(taskDir, '相册');
  await ensureDir(albumDir);
  await fs.promises.writeFile(
    path.join(taskDir, '任务详情.json'),
    JSON.stringify({
      scene_name: 'album-scene',
      route_name: 'r1',
      status: 'succeeded',
      albumDir: '相册',
    }),
    'utf8',
  );
  await fs.promises.writeFile(path.join(albumDir, 'shot-01.png'), MINIMAL_PNG);
  await fs.promises.writeFile(path.join(albumDir, 'notes.txt'), 'ignore', 'utf8');
  await fs.promises.writeFile(path.join(albumDir, 'shot-02.PNG'), MINIMAL_PNG);

  const listResp = await request(http)
    .get(`/uav/inspect/${encodeURIComponent(taskId)}/album`)
    .query({ scene_name: 'album-scene' });
  assert.equal(listResp.status, 200);
  assert.equal(listResp.body.ok, true);
  assert.equal(listResp.body.data.albumDir, '相册');
  assert.deepEqual(
    listResp.body.data.photos.map((p) => p.name).sort(),
    ['shot-01.png', 'shot-02.PNG'].sort(),
  );

  const photoResp = await request(http)
    .get(`/uav/inspect/${encodeURIComponent(taskId)}/album/${encodeURIComponent('shot-01.png')}`)
    .query({ scene_name: 'album-scene' })
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(photoResp.status, 200);
  assert.match(String(photoResp.headers['content-type'] || ''), /image\/png/i);
  assert.ok(Buffer.isBuffer(photoResp.body));
  assert.equal(photoResp.body.equals(MINIMAL_PNG), true);

  const escapeResp = await request(http)
    .get(`/uav/inspect/${encodeURIComponent(taskId)}/album/${encodeURIComponent('../任务详情.json')}`)
    .query({ scene_name: 'album-scene' });
  assert.equal(escapeResp.status, 400);
});
