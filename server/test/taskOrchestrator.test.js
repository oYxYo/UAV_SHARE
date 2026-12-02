const assert = require('assert/strict');
const test = require('node:test');
const { createTaskOrchestrator } = require('../features/task/taskOrchestrator');

function createHarness(extraDeps = {}) {
  const timers = [];
  const broadcasts = [];
  const scheduledAcks = [];
  const clearedAcks = [];
  const inspectRecords = [];
  let clock = 0;

  const orchestrator = createTaskOrchestrator({
    broadcastToClients: (payload) => broadcasts.push(payload),
    recordFlightLogEvent: (event) => ({ ...event, eventId: `event-${broadcasts.length}` }),
    flightLogEventTypes: {
      task_status_changed: 'task_status_changed',
      task_failed: 'task_failed',
      cmd_ack_timeout: 'cmd_ack_timeout',
    },
    recordInspectTask: (key, record) => inspectRecords.push({ key, record }),
    getLatestRunningInspectTaskId: () => null,
    activateUavVideoStream: ({ task }) => {
      task.videoStream = {
        readyAt: '2026-07-30T00:00:00.000Z',
        url: 'ws://video',
        rtspUrl: 'rtsp://video',
      };
    },
    scheduleCommandAck: (entry) => scheduledAcks.push(entry),
    clearCommandAck: (...args) => clearedAcks.push(args),
    activeTimeoutMs: 10,
    stopTimeoutMs: 10,
    setTimer(fn, ms) {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer(timer) {
      timer.cleared = true;
    },
    now: () => `2026-07-30T00:00:${String(clock++).padStart(2, '0')}.000Z`,
    ...extraDeps,
  });

  function createMapping(taskId = 'TASK_MAPPING_1', key = 'UAV-1') {
    return orchestrator.createMappingTask({
      taskId,
      key,
      ip: '127.0.0.1',
      port: '8071',
      mapName: 'Map-A',
      createdAt: '2026-07-30T00:00:00.000Z',
      sceneKey: 'map-a',
    });
  }

  function createInspect(taskId = 'TASK_INSPECT_1', key = 'UAV-1') {
    return orchestrator.createInspectTask({
      taskId,
      key,
      ip: '127.0.0.1',
      port: '8071',
      sceneName: 'Scene-A',
      routeName: 'Route-A',
      execTime: 'now',
      createdAt: '2026-07-30T00:00:00.000Z',
      sceneKey: 'scene-a',
    });
  }

  return {
    orchestrator,
    timers,
    broadcasts,
    scheduledAcks,
    clearedAcks,
    inspectRecords,
    createMapping,
    createInspect,
  };
}

test('mapping ACK acknowledges task and mission_state=mapping activates it', () => {
  const h = createHarness();
  const accepted = h.createMapping('TASK_MAPPING_OK');

  h.orchestrator.onCommandAck({
    key: accepted.key,
    cmdType: 'cmd_mapping',
    taskId: accepted.taskId,
    ok: true,
    reason: null,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.equal(accepted.status, 'acknowledged');
  assert.equal(accepted.startCommand.status, 'acknowledged');

  h.orchestrator.handleRobotState({
    key: accepted.key,
    data: { mission_state: 'mapping', in_mapping: false, timestamp: '2026-07-30T00:00:01.500Z' },
  });
  assert.equal(accepted.status, 'active');

  const rejected = h.createMapping('TASK_MAPPING_REJECT', 'UAV-2');
  h.orchestrator.onCommandAck({
    key: rejected.key,
    cmdType: 'cmd_mapping',
    taskId: rejected.taskId,
    ok: false,
    reason: 'busy',
    receivedAt: '2026-07-30T00:00:02.000Z',
  });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.startCommand.status, 'rejected');
  assert.equal(rejected.failure.code, 'mapping_ack_rejected');
  assert.equal(h.orchestrator.getMappingTaskId(rejected.key), null);
});

test('mapping ACK timeout records timeout and fails task', () => {
  const h = createHarness();
  const task = h.createMapping();

  h.orchestrator.onCommandAckTimeout({
    key: task.key,
    taskId: task.taskId,
    cmdType: 'cmd_mapping',
    taskKind: 'mapping',
    ts: '2026-07-30T00:00:03.000Z',
  });

  assert.equal(task.status, 'failed');
  assert.equal(task.startCommand.status, 'timed_out');
  assert.equal(task.failure.code, 'mapping_ack_timeout');
  assert.equal(
    h.broadcasts.some((item) => item.type === 'flight_log_event' && item.data.type === 'cmd_ack_timeout'),
    true,
  );
});

test('in_mapping telemetry does not activate an acknowledged mapping task', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });

  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'no_mission',
      in_mapping: true,
      timestamp: '2026-07-30T00:00:02.000Z',
    },
  });

  assert.equal(task.status, 'acknowledged');
  assert.equal(task.runtime.inMapping, true);
});

test('inspect acknowledged becomes active on inspecting robot state', () => {
  const h = createHarness();
  const task = h.createInspect();

  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_inspect',
    taskId: task.taskId,
    ok: true,
    reason: null,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.equal(task.status, 'acknowledged');

  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'inspecting',
      in_mapping: false,
      timestamp: '2026-07-30T00:00:02.000Z',
    },
  });
  assert.equal(task.status, 'active');
  assert.equal(task.runtime.firstActiveAt, '2026-07-30T00:00:02.000Z');
  assert.equal(h.timers[0].cleared, true);
});

test('trajectory_not_found inspect ACK preserves stable failure code', () => {
  const h = createHarness();
  const task = h.createInspect('TASK_INSPECT_NO_TRAJECTORY');
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_inspect',
    taskId: task.taskId,
    ok: false,
    reason: 'trajectory_not_found',
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.equal(task.status, 'failed');
  assert.equal(task.failure.code, 'trajectory_not_found');
});

test('active task waits on no_mission then fails after stop timeout', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.equal(task.status, 'acknowledged');

  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'mapping',
      in_mapping: false,
      timestamp: '2026-07-30T00:00:01.500Z',
    },
  });

  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'no_mission',
      in_mapping: false,
      timestamp: '2026-07-30T00:00:02.000Z',
    },
  });

  assert.equal(task.status, 'ending');
  const stopTimer = h.timers.at(-1);
  assert.equal(stopTimer.ms, 10);
  stopTimer.fn();
  assert.equal(task.status, 'failed');
  assert.equal(task.failure.code, 'mapping_stop_timeout');
});

test('late mapping_result after no_mission still succeeds', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'mapping',
      timestamp: '2026-07-30T00:00:01.500Z',
    },
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'no_mission',
      timestamp: '2026-07-30T00:00:02.000Z',
    },
  });
  assert.equal(task.status, 'ending');

  h.orchestrator.handleMappingResult({
    key: task.key,
    taskId: task.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:00:02.500Z',
  });
  assert.equal(task.status, 'succeeded');
  assert.equal(h.timers.at(-1).cleared, true);
});

test('no_mission during ending does not reset existing stop timeout', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:00.500Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'mapping', timestamp: '2026-07-30T00:00:00.750Z' },
  });
  h.orchestrator.beginMappingEnd(task.key, task.taskId, '2026-07-30T00:00:01.000Z');
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_end_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:02.000Z',
  });
  assert.equal(task.status, 'ending');
  const stopTimer = h.timers.at(-1);
  const timerCountBefore = h.timers.length;

  h.orchestrator.handleRobotState({
    key: task.key,
    data: {
      mission_state: 'no_mission',
      timestamp: '2026-07-30T00:00:02.500Z',
    },
  });

  assert.equal(task.status, 'ending');
  assert.equal(h.timers.length, timerCountBefore);
  assert.equal(stopTimer.cleared, false);
});

test('mapping stop timeout fails ending task', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:00.500Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'mapping', timestamp: '2026-07-30T00:00:00.750Z' },
  });
  h.orchestrator.beginMappingEnd(task.key, task.taskId, '2026-07-30T00:00:01.000Z');
  assert.equal(task.status, 'active');
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_end_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:02.000Z',
  });

  const stopTimer = h.timers.at(-1);
  assert.equal(task.status, 'ending');
  assert.equal(stopTimer.ms, 10);
  stopTimer.fn();
  assert.equal(task.status, 'failed');
  assert.equal(task.failure.code, 'mapping_stop_timeout');
});

test('cmd_end_mapping rejection keeps mapping active', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:00.500Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'mapping', timestamp: '2026-07-30T00:00:00.750Z' },
  });

  h.orchestrator.beginMappingEnd(task.key, task.taskId, '2026-07-30T00:00:01.000Z');
  assert.equal(task.status, 'active');
  assert.equal(task.endCommand.status, 'sent');

  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_end_mapping',
    taskId: task.taskId,
    ok: false,
    reason: 'busy',
    receivedAt: '2026-07-30T00:00:02.000Z',
  });

  assert.equal(task.status, 'active');
  assert.equal(task.endCommand.status, 'rejected');
  assert.equal(task.endCommand.reason, 'busy');
});

test('task results use unified terminal statuses and reject unknown process', async () => {
  const h = createHarness();
  const succeeded = h.createMapping('TASK_MAPPING_SUCCESS');
  h.orchestrator.handleMappingResult({
    key: succeeded.key,
    taskId: succeeded.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:00:01.000Z',
  });
  await Promise.resolve();
  assert.equal(succeeded.status, 'succeeded');

  const cancelled = h.createMapping('TASK_MAPPING_CANCELLED', 'UAV-2');
  h.orchestrator.handleMappingResult({
    key: cancelled.key,
    taskId: cancelled.taskId,
    process: 'cancelled',
    timestamp: '2026-07-30T00:00:02.000Z',
  });
  await Promise.resolve();
  assert.equal(cancelled.status, 'cancelled');

  const invalid = h.createInspect('TASK_INSPECT_INVALID', 'UAV-3');
  h.orchestrator.handleInspectResult({
    key: invalid.key,
    taskId: invalid.taskId,
    process: 'unknown',
    timestamp: '2026-07-30T00:00:03.000Z',
  });
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.failure.code, 'invalid_result_process');
});

test('reset clears task timers and stores', () => {
  const h = createHarness();
  const task = h.createInspect();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_inspect',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.equal(h.timers[0].cleared, false);

  h.orchestrator.reset();
  assert.equal(h.timers[0].cleared, true);
  assert.equal(h.orchestrator.getInspectTask(task.taskId), null);
  assert.deepEqual(h.orchestrator.getUavBusyInfo(task.key), { busy: false });
});

test('busy query reports mapping and clears after failure', () => {
  const h = createHarness();
  const task = h.createMapping();
  assert.deepEqual(h.orchestrator.getUavBusyInfo(task.key), {
    busy: true,
    reason: 'mapping',
    taskId: task.taskId,
    status: 'sent',
  });

  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: false,
    reason: 'rejected',
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  assert.deepEqual(h.orchestrator.getUavBusyInfo(task.key), { busy: false });
});

test('cmd_return ACK reject keeps inspect task running and only updates endCommand', () => {
  const h = createHarness();
  const task = h.createInspect();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_inspect',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'inspecting', timestamp: '2026-07-30T00:00:02.000Z' },
  });
  assert.equal(task.status, 'active');

  const returnTaskId = 'TASK_RETURN_1';
  h.orchestrator.beginFlightCommand(task.key, 'cmd_return', returnTaskId, '2026-07-30T00:00:03.000Z');
  assert.equal(task.status, 'active');
  assert.equal(task.endCommand?.taskId, returnTaskId);

  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_return',
    taskId: returnTaskId,
    ok: false,
    reason: 'busy',
    receivedAt: '2026-07-30T00:00:04.000Z',
  });

  assert.equal(task.status, 'active');
  assert.equal(task.failure.code, null);
  assert.equal(task.endCommand.status, 'rejected');
  assert.equal(task.endCommand.reason, 'busy');
  assert.equal(h.orchestrator.getInspectTask(task.taskId)?.status, 'active');
  assert.equal(
    h.broadcasts.some((item) => item.type === 'flight_log_event' && item.data.type === 'task_failed'),
    false,
  );
});

test('cmd_land ACK timeout keeps mapping task running and records timeout log', () => {
  const h = createHarness();
  const task = h.createMapping();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_mapping',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'mapping', timestamp: '2026-07-30T00:00:01.500Z' },
  });
  assert.equal(task.status, 'active');

  const landTaskId = 'TASK_LAND_1';
  h.orchestrator.beginFlightCommand(task.key, 'cmd_land', landTaskId, '2026-07-30T00:00:02.000Z');
  assert.equal(task.status, 'active');

  h.orchestrator.onCommandAckTimeout({
    key: task.key,
    taskId: landTaskId,
    cmdType: 'cmd_land',
    taskKind: 'flight',
    ts: '2026-07-30T00:00:03.000Z',
  });

  assert.equal(task.status, 'active');
  assert.equal(task.failure.code, null);
  assert.equal(task.endCommand.status, 'timed_out');
  assert.equal(h.orchestrator.getMappingTaskId(task.key), task.taskId);
  assert.equal(
    h.broadcasts.some((item) => item.type === 'flight_log_event' && item.data.type === 'cmd_ack_timeout'),
    true,
  );
  assert.equal(
    h.broadcasts.some((item) => item.type === 'flight_log_event' && item.data.type === 'task_failed'),
    false,
  );
});

test('cmd_return ACK success moves inspect task to ending', () => {
  const h = createHarness();
  const task = h.createInspect();
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_inspect',
    taskId: task.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:01.000Z',
  });
  h.orchestrator.handleRobotState({
    key: task.key,
    data: { mission_state: 'inspecting', timestamp: '2026-07-30T00:00:02.000Z' },
  });

  const returnTaskId = 'TASK_RETURN_OK';
  h.orchestrator.beginFlightCommand(task.key, 'cmd_return', returnTaskId, '2026-07-30T00:00:03.000Z');
  h.orchestrator.onCommandAck({
    key: task.key,
    cmdType: 'cmd_return',
    taskId: returnTaskId,
    ok: true,
    receivedAt: '2026-07-30T00:00:04.000Z',
  });

  assert.equal(task.status, 'ending');
  assert.equal(task.endCommand.status, 'acknowledged');
  assert.equal(h.timers.some((timer) => !timer.cleared && timer.ms === 10), true);
});

test('terminal inspect and mapping tasks invoke pointcloud finalize hooks', async () => {
  const inspectFinalized = [];
  const mappingFinalized = [];
  const h = createHarness({
    onInspectPointcloudFinalize: async (task) => {
      inspectFinalized.push(task.taskId);
    },
    onMappingPointcloudFinalize: async (task) => {
      mappingFinalized.push(task.taskId);
    },
  });

  const inspect = h.createInspect('TASK_INSPECT_DONE');
  h.orchestrator.handleInspectResult({
    key: inspect.key,
    taskId: inspect.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:00:01.000Z',
  });
  await Promise.resolve();
  assert.deepEqual(inspectFinalized, ['TASK_INSPECT_DONE']);

  const mapping = h.createMapping('TASK_MAPPING_DONE', 'UAV-2');
  h.orchestrator.handleMappingResult({
    key: mapping.key,
    taskId: mapping.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:00:02.000Z',
  });
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  assert.deepEqual(mappingFinalized, ['TASK_MAPPING_DONE']);
});

test('every terminal path stops task recording (success / failed / cancelled / timeout)', async () => {
  const stops = [];
  const deletedStreams = [];
  const h = createHarness({
    stopTaskRecordingAndPersist: async (ip, port, taskId, reason, at, terminalStatus) => {
      stops.push({ ip, port, taskId, reason, at, terminalStatus });
    },
    deleteVideoStream: (key) => deletedStreams.push(key),
  });

  const inspectOk = h.createInspect('TASK_INSPECT_OK', 'UAV-I1');
  h.orchestrator.handleInspectResult({
    key: inspectOk.key,
    taskId: inspectOk.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:01:00.000Z',
  });

  const inspectFail = h.createInspect('TASK_INSPECT_FAIL', 'UAV-I2');
  h.orchestrator.handleInspectResult({
    key: inspectFail.key,
    taskId: inspectFail.taskId,
    process: 'failed',
    timestamp: '2026-07-30T00:01:01.000Z',
  });

  const inspectCancel = h.createInspect('TASK_INSPECT_CANCEL', 'UAV-I3');
  h.orchestrator.handleInspectResult({
    key: inspectCancel.key,
    taskId: inspectCancel.taskId,
    process: 'cancelled',
    timestamp: '2026-07-30T00:01:02.000Z',
  });

  const mappingOk = h.createMapping('TASK_MAPPING_OK', 'UAV-M1');
  h.orchestrator.handleMappingResult({
    key: mappingOk.key,
    taskId: mappingOk.taskId,
    process: 'success',
    timestamp: '2026-07-30T00:01:03.000Z',
  });

  const mappingFail = h.createMapping('TASK_MAPPING_FAIL', 'UAV-M2');
  h.orchestrator.handleMappingResult({
    key: mappingFail.key,
    taskId: mappingFail.taskId,
    process: 'failed',
    timestamp: '2026-07-30T00:01:04.000Z',
  });

  const mappingCancel = h.createMapping('TASK_MAPPING_CANCEL', 'UAV-M3');
  h.orchestrator.handleMappingResult({
    key: mappingCancel.key,
    taskId: mappingCancel.taskId,
    process: 'cancelled',
    timestamp: '2026-07-30T00:01:05.000Z',
  });

  const mappingTimeout = h.createMapping('TASK_MAPPING_TIMEOUT', 'UAV-M4');
  // Fire mapping_active_timeout via the active timer scheduled on ack.
  h.orchestrator.onCommandAck({
    key: mappingTimeout.key,
    cmdType: 'cmd_mapping',
    taskId: mappingTimeout.taskId,
    ok: true,
    receivedAt: '2026-07-30T00:01:06.000Z',
  });
  const activeTimer = h.timers.find((timer) => !timer.cleared && timer.ms === 10);
  assert.ok(activeTimer);
  activeTimer.fn();

  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  const byTaskId = Object.fromEntries(stops.map((s) => [s.taskId, s]));
  assert.equal(byTaskId.TASK_INSPECT_OK.terminalStatus, 'succeeded');
  assert.equal(byTaskId.TASK_INSPECT_FAIL.terminalStatus, 'failed');
  assert.equal(byTaskId.TASK_INSPECT_FAIL.reason, 'inspect_result_failed');
  assert.equal(byTaskId.TASK_INSPECT_CANCEL.terminalStatus, 'cancelled');
  assert.equal(byTaskId.TASK_MAPPING_OK.terminalStatus, 'succeeded');
  assert.equal(byTaskId.TASK_MAPPING_FAIL.terminalStatus, 'failed');
  assert.equal(byTaskId.TASK_MAPPING_FAIL.reason, 'mapping_result_failed');
  assert.equal(byTaskId.TASK_MAPPING_CANCEL.terminalStatus, 'cancelled');
  assert.equal(byTaskId.TASK_MAPPING_TIMEOUT.terminalStatus, 'failed');
  assert.equal(byTaskId.TASK_MAPPING_TIMEOUT.reason, 'mapping_active_timeout');
  assert.equal(stops.length, 7);
  assert.equal(deletedStreams.includes('UAV-M2'), true);
  assert.equal(deletedStreams.includes('UAV-M4'), true);
});
