'use strict';

const {
  IN_FLIGHT_TASK_STATUSES,
  isTerminalTaskStatus,
  taskStatusFromResultProcess,
} = require('./taskStatus');

function createTaskOrchestrator(deps = {}) {
  const {
    broadcastToClients = () => {},
    recordFlightLogEvent = () => null,
    flightLogEventTypes = {},
    recordInspectTask = () => {},
    getLatestRunningInspectTaskId = () => null,
    activateUavVideoStream = () => null,
    stopTaskRecordingAndPersist = async () => {},
    updatePreviewMetaFromMapping = async () => {},
    finalizeMappingPreviewMeta = null,
    onMappingPointcloudFinalize = null,
    onInspectPointcloudFinalize = null,
    sanitizeSceneKey = (value) => String(value || ''),
    deleteVideoStream = () => {},
    scheduleCommandAck = () => {},
    clearCommandAck = () => {},
    commandAckTimeoutMs = 20000,
    activeTimeoutMs = 10000,
    stopTimeoutMs = 10000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    now = () => new Date().toISOString(),
  } = deps;

  const mappingTasks = new Map();
  const mappingTaskStore = new Map();
  const inspectTaskStateStore = new Map();
  const activeInspectTasks = new Map();
  let stopTimeoutMsOverride = null;

  function timestamp(value) {
    return typeof value === 'string' && value ? value : now();
  }

  function createCommandState(cmdType, taskId, sentAt) {
    return {
      cmdType,
      taskId,
      status: 'sent',
      sentAt,
      ackAt: null,
      reason: null,
    };
  }

  function acknowledgeCommand(command, ok, reason, at) {
    if (!command) return;
    command.status = ok ? 'acknowledged' : 'rejected';
    command.ackAt = at;
    command.reason = reason || null;
  }

  function timeoutCommand(command, at) {
    if (!command) return;
    command.status = 'timed_out';
    command.reason = 'ack_timeout';
    command.ackAt = at;
  }

  function createTaskRuntime() {
    return {
      inMapping: null,
      missionState: null,
      firstActiveAt: null,
      lastActiveAt: null,
      inactiveAt: null,
      lastRobotStateAt: null,
    };
  }

  function createTaskFailure() {
    return { code: null, message: null, at: null };
  }

  function createVideoStreamState() {
    return {
      streamStatus: null,
      urlIssuedAt: null,
      readyAt: null,
      url: null,
      rtspUrl: null,
      error: null,
    };
  }

  function createPointcloudState() {
    return { firstChunkAt: null, lastChunkAt: null, chunkCount: 0 };
  }

  function clearTimerField(task, field) {
    if (task && task[field]) {
      clearTimer(task[field]);
      task[field] = null;
    }
  }

  function clearAllTaskTimers(task) {
    clearTimerField(task, 'ackTimer');
    clearTimerField(task, 'activeTimer');
    clearTimerField(task, 'stopTimer');
  }

  function serializeMappingTask(task) {
    if (!task) return null;
    return {
      taskType: 'mapping',
      mappingTaskId: task.taskId,
      taskId: task.taskId,
      key: task.key,
      uavKey: task.key,
      serialNumber: task.key,
      ip: task.ip,
      port: task.port,
      mapName: task.mapName,
      status: task.status,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt,
      startCommand: task.startCommand,
      videoStream: task.videoStream,
      infraredVideoStream: task.infraredVideoStream || createVideoStreamState(),
      endCommand: task.endCommand,
      runtime: task.runtime,
      pointcloud: task.pointcloud,
      failure: task.failure.code ? task.failure : null,
    };
  }

  function serializeInspectTask(task) {
    if (!task) return null;
    return {
      taskType: 'inspect',
      inspectTaskId: task.taskId,
      taskId: task.taskId,
      key: task.key,
      uavKey: task.key,
      serialNumber: task.key,
      ip: task.ip,
      port: task.port,
      scene_name: task.sceneName,
      route_name: task.routeName,
      exec_time: task.execTime,
      status: task.status,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt,
      startCommand: task.startCommand,
      videoStream: task.videoStream,
      infraredVideoStream: task.infraredVideoStream || createVideoStreamState(),
      endCommand: task.endCommand,
      runtime: task.runtime,
      pointcloud: task.pointcloud,
      failure: task.failure.code ? task.failure : null,
    };
  }

  function emitTaskStatus(payload) {
    const eventType = payload?.taskType === 'inspect' ? 'inspect_task_status' : 'mapping_task_status';
    try {
      broadcastToClients({ type: eventType, data: payload });
    } catch {
      // Broadcast failures must not alter task transitions.
    }
  }

  function recordTaskStatusChange({ key, taskId, taskType, fromStatus, toStatus, reason, ts }) {
    try {
      const ev = recordFlightLogEvent({
        uavKey: key,
        type: flightLogEventTypes.task_status_changed,
        ts: timestamp(ts),
        taskId,
        payload: { taskType, fromStatus, toStatus, reason: reason || null },
      });
      if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
    } catch {
      // Flight logging is best effort.
    }
  }

  function recordTaskFailure({ key, taskId, taskType, code, message, ts }) {
    try {
      const ev = recordFlightLogEvent({
        uavKey: key,
        type: flightLogEventTypes.task_failed,
        level: 'error',
        ts: timestamp(ts),
        taskId,
        payload: { taskType, code, message: message || code },
      });
      if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
    } catch {
      // Flight logging is best effort.
    }
  }

  function updateMappingTaskStatus(task, nextStatus, reason, ts) {
    if (!task) return null;
    const at = timestamp(ts);
    const prev = task.status;
    if (prev === nextStatus) {
      task.updatedAt = at;
    } else {
      task.status = nextStatus;
      task.updatedAt = at;
      recordTaskStatusChange({
        key: task.key,
        taskId: task.taskId,
        taskType: 'mapping',
        fromStatus: prev,
        toStatus: nextStatus,
        reason,
        ts: at,
      });
    }
    emitTaskStatus(serializeMappingTask(task));
    return task;
  }

  function updateInspectTaskStatus(task, nextStatus, reason, ts) {
    if (!task) return null;
    const at = timestamp(ts);
    const prev = task.status;
    if (prev === nextStatus) {
      task.updatedAt = at;
    } else {
      task.status = nextStatus;
      task.updatedAt = at;
      recordTaskStatusChange({
        key: task.key,
        taskId: task.taskId,
        taskType: 'inspect',
        fromStatus: prev,
        toStatus: nextStatus,
        reason,
        ts: at,
      });
    }
    recordInspectTask(task.key, {
      inspectTaskId: task.taskId,
      scene_name: task.sceneName,
      route_name: task.routeName,
      exec_time: task.execTime,
      status: nextStatus,
      createdAt: task.createdAt,
    });
    emitTaskStatus(serializeInspectTask(task));
    return task;
  }

  function runPointcloudFinalize(handler, task) {
    if (typeof handler !== 'function' || !task) return Promise.resolve();
    return Promise.resolve()
      .then(() => handler(task))
      .catch(() => {});
  }

  /** Stop/mux task recording without blocking the terminal status transition. */
  function stopTaskRecordingBestEffort(task, reason, at, terminalStatus = null) {
    if (!task || !task.ip || !task.port || !task.taskId) return;
    void Promise.resolve(
      stopTaskRecordingAndPersist(
        task.ip,
        task.port,
        task.taskId,
        reason,
        at,
        terminalStatus,
      ),
    ).catch(() => {});
  }

  function failMappingTask(task, code, message, ts) {
    if (!task || isTerminalTaskStatus(task.status)) return;
    const at = timestamp(ts);
    clearAllTaskTimers(task);
    task.failure = { code, message: message || code, at };
    task.finishedAt = at;
    deleteVideoStream(task.key);
    updateMappingTaskStatus(task, 'failed', code, at);
    mappingTasks.delete(task.key);
    recordTaskFailure({ key: task.key, taskId: task.taskId, taskType: 'mapping', code, message, ts: at });
    stopTaskRecordingBestEffort(task, code, at, 'failed');
    void runPointcloudFinalize(onMappingPointcloudFinalize, task);
  }

  async function finishMappingTask(task, reason, ts) {
    if (!task || isTerminalTaskStatus(task.status)) return;
    const at = timestamp(ts);
    clearAllTaskTimers(task);
    task.finishedAt = at;
    deleteVideoStream(task.key);
    mappingTasks.delete(task.key);
    updateMappingTaskStatus(task, 'succeeded', reason || 'succeeded', at);
    stopTaskRecordingBestEffort(task, reason || 'mapping_succeeded', at, 'succeeded');
    await runPointcloudFinalize(onMappingPointcloudFinalize, task);
    if (typeof finalizeMappingPreviewMeta === 'function') {
      await finalizeMappingPreviewMeta(task);
    } else if (task.mapName) {
      try {
        await updatePreviewMetaFromMapping(sanitizeSceneKey(task.mapName), {
          mappingTaskId: task.taskId,
        });
      } catch {
        // Preview metadata is best effort and must not block the terminal transition.
      }
    }
  }

  async function cancelMappingTask(task, reason, ts) {
    if (!task || isTerminalTaskStatus(task.status)) return;
    const at = timestamp(ts);
    clearAllTaskTimers(task);
    task.finishedAt = at;
    deleteVideoStream(task.key);
    mappingTasks.delete(task.key);
    updateMappingTaskStatus(task, 'cancelled', reason || 'cancelled', at);
    stopTaskRecordingBestEffort(task, reason || 'mapping_cancelled', at, 'cancelled');
    await runPointcloudFinalize(onMappingPointcloudFinalize, task);
  }

  function failInspectTask(task, code, message, ts) {
    if (!task || isTerminalTaskStatus(task.status)) return;
    const at = timestamp(ts);
    clearAllTaskTimers(task);
    task.failure = { code, message: message || code, at };
    task.finishedAt = at;
    activeInspectTasks.delete(task.key);
    updateInspectTaskStatus(task, 'failed', code, at);
    recordTaskFailure({ key: task.key, taskId: task.taskId, taskType: 'inspect', code, message, ts: at });
    stopTaskRecordingBestEffort(task, code, at, 'failed');
    void runPointcloudFinalize(onInspectPointcloudFinalize, task);
  }

  function finishInspectTask(task, status, reason, ts) {
    if (!task || isTerminalTaskStatus(task.status)) return;
    const at = timestamp(ts);
    clearAllTaskTimers(task);
    task.finishedAt = at;
    activeInspectTasks.delete(task.key);
    updateInspectTaskStatus(task, status, reason || status, at);
    stopTaskRecordingBestEffort(task, reason || status, at, status);
    void runPointcloudFinalize(onInspectPointcloudFinalize, task);
  }

  function getStopTimeoutMs() {
    return Number.isFinite(stopTimeoutMsOverride) && stopTimeoutMsOverride > 0
      ? stopTimeoutMsOverride
      : stopTimeoutMs;
  }

  function scheduleInspectActiveTimeout(task) {
    if (!task) return;
    clearTimerField(task, 'activeTimer');
    task.activeTimer = setTimer(() => {
      failInspectTask(
        task,
        'inspect_active_timeout',
        'UAV ACKed cmd_inspect but did not report an inspecting mission state',
      );
    }, activeTimeoutMs);
  }

  function scheduleMappingActiveTimeout(task) {
    if (!task) return;
    clearTimerField(task, 'activeTimer');
    task.activeTimer = setTimer(() => {
      failMappingTask(
        task,
        'mapping_active_timeout',
        'UAV ACKed cmd_mapping but did not report mission_state=mapping',
      );
    }, activeTimeoutMs);
  }

  function scheduleMappingStopTimeout(task) {
    if (!task) return;
    clearTimerField(task, 'stopTimer');
    task.stopTimer = setTimer(() => {
      failMappingTask(
        task,
        'mapping_stop_timeout',
        'UAV did not report mapping_result while ending',
      );
    }, getStopTimeoutMs());
  }

  function scheduleInspectStopTimeout(task) {
    if (!task) return;
    clearTimerField(task, 'stopTimer');
    task.stopTimer = setTimer(() => {
      failInspectTask(
        task,
        'inspect_stop_timeout',
        'UAV did not report inspect_result while ending',
      );
    }, getStopTimeoutMs());
  }

  /**
   * mission_state=no_mission may arrive before mapping_result / inspect_result.
   * Enter ending and wait for the result within the stop timeout instead of failing immediately.
   */
  function awaitResultAfterNoMission(task, taskType, ts) {
    if (!task || !shouldAwaitResultOnNoMission(task)) return false;
    const at = timestamp(ts);
    task.runtime.inactiveAt = at;
    if (task.status !== 'ending') {
      if (taskType === 'mapping') {
        updateMappingTaskStatus(task, 'ending', 'robot_state_no_mission', at);
        scheduleMappingStopTimeout(task);
      } else {
        updateInspectTaskStatus(task, 'ending', 'robot_state_no_mission', at);
        scheduleInspectStopTimeout(task);
      }
      return true;
    }
    if (!task.stopTimer) {
      if (taskType === 'mapping') scheduleMappingStopTimeout(task);
      else scheduleInspectStopTimeout(task);
    } else if (taskType === 'mapping') {
      emitTaskStatus(serializeMappingTask(task));
    } else {
      emitTaskStatus(serializeInspectTask(task));
    }
    return true;
  }

  function createMappingTask({ taskId, key, ip, port, mapName, createdAt, sceneKey }) {
    const at = timestamp(createdAt);
    mappingTasks.set(key, taskId);
    const task = {
      taskId,
      key,
      ip: String(ip),
      port: String(port),
      mapName,
      status: 'sent',
      createdAt: at,
      updatedAt: at,
      finishedAt: null,
      startCommand: createCommandState('cmd_mapping', taskId, at),
      videoStream: createVideoStreamState(),
      infraredVideoStream: createVideoStreamState(),
      endCommand: null,
      runtime: createTaskRuntime(),
      pointcloud: createPointcloudState(),
      failure: createTaskFailure(),
      ackTimer: null,
      activeTimer: null,
      stopTimer: null,
    };
    mappingTaskStore.set(taskId, task);
    emitTaskStatus(serializeMappingTask(task));
    scheduleCommandAck({ key, taskId, cmdType: 'cmd_mapping', taskKind: 'mapping' });
    activateUavVideoStream({ ip: task.ip, port: task.port, taskId, sceneKey, task });
    emitTaskStatus(serializeMappingTask(task));
    return task;
  }

  function createInspectTask({
    taskId,
    key,
    ip,
    port,
    sceneName,
    routeName,
    execTime,
    createdAt,
    sceneKey,
  }) {
    const at = timestamp(createdAt);
    const task = {
      taskId,
      key,
      ip: String(ip),
      port: String(port),
      sceneName: String(sceneName || ''),
      routeName: String(routeName || ''),
      execTime: String(execTime || ''),
      status: 'sent',
      createdAt: at,
      updatedAt: at,
      finishedAt: null,
      startCommand: createCommandState('cmd_inspect', taskId, at),
      videoStream: createVideoStreamState(),
      infraredVideoStream: createVideoStreamState(),
      endCommand: null,
      runtime: createTaskRuntime(),
      pointcloud: createPointcloudState(),
      failure: createTaskFailure(),
      ackTimer: null,
      activeTimer: null,
      stopTimer: null,
    };
    inspectTaskStateStore.set(taskId, task);
    activeInspectTasks.set(key, taskId);
    updateInspectTaskStatus(task, 'sent', 'cmd_inspect_sent', at);
    scheduleCommandAck({ key, taskId, cmdType: 'cmd_inspect', taskKind: 'inspect' });
    activateUavVideoStream({ ip: task.ip, port: task.port, taskId, sceneKey, task });
    emitTaskStatus(serializeInspectTask(task));
    return task;
  }

  function beginMappingEnd(key, taskId, ts) {
    const task = mappingTaskStore.get(taskId);
    if (!task || task.key !== key) return null;
    const at = timestamp(ts);
    task.endCommand = createCommandState('cmd_end_mapping', taskId, at);
    scheduleCommandAck({ key, taskId, cmdType: 'cmd_end_mapping', taskKind: 'mapping' });
    emitTaskStatus(serializeMappingTask(task));
    return task;
  }

  function currentInspectTaskId(key) {
    return activeInspectTasks.get(key) || getLatestRunningInspectTaskId(key);
  }

  /** Attach pending return/land endCommand without interrupting the running task. */
  function attachPendingFlightEndCommand(key, cmdType, commandTaskId, ts) {
    const at = timestamp(ts);
    const mappingTaskId = mappingTasks.get(key);
    const mappingTask = mappingTaskId ? mappingTaskStore.get(mappingTaskId) : null;
    if (mappingTask && IN_FLIGHT_TASK_STATUSES.has(mappingTask.status)) {
      mappingTask.endCommand = createCommandState(cmdType, commandTaskId, at);
    }
    const inspectTaskId = currentInspectTaskId(key);
    const inspectTask = inspectTaskId ? inspectTaskStateStore.get(inspectTaskId) : null;
    if (inspectTask && IN_FLIGHT_TASK_STATUSES.has(inspectTask.status)) {
      inspectTask.endCommand = createCommandState(cmdType, commandTaskId, at);
    }
  }

  function commitFlightEndCommand(task, taskType, cmdType, ts) {
    if (!task || !IN_FLIGHT_TASK_STATUSES.has(task.status)) return;
    const at = timestamp(ts);
    if (task.status !== 'ending') {
      if (taskType === 'mapping') {
        updateMappingTaskStatus(task, 'ending', cmdType, at);
        scheduleMappingStopTimeout(task);
      } else {
        updateInspectTaskStatus(task, 'ending', cmdType, at);
        scheduleInspectStopTimeout(task);
      }
      return;
    }
    if (taskType === 'mapping') emitTaskStatus(serializeMappingTask(task));
    else emitTaskStatus(serializeInspectTask(task));
  }

  /**
   * cmd_return / cmd_land ACK reject or timeout: log only; do not fail or interrupt
   * an in-progress inspect/mapping task.
   */
  function handleFlightAckFailure({ key, taskId, ts, ok, reason, isTimeout }) {
    const at = timestamp(ts);
    const mappingTaskId = mappingTasks.get(key);
    const mappingTask = mappingTaskId ? mappingTaskStore.get(mappingTaskId) : null;
    if (mappingTask?.endCommand?.taskId === taskId) {
      if (isTimeout) timeoutCommand(mappingTask.endCommand, at);
      else acknowledgeCommand(mappingTask.endCommand, ok, reason, at);
      clearTimerField(mappingTask, 'stopTimer');
      emitTaskStatus(serializeMappingTask(mappingTask));
    }
    const inspectTaskId = currentInspectTaskId(key);
    const inspectTask = inspectTaskId ? inspectTaskStateStore.get(inspectTaskId) : null;
    if (inspectTask?.endCommand?.taskId === taskId) {
      if (isTimeout) timeoutCommand(inspectTask.endCommand, at);
      else acknowledgeCommand(inspectTask.endCommand, ok, reason, at);
      clearTimerField(inspectTask, 'stopTimer');
      emitTaskStatus(serializeInspectTask(inspectTask));
    }
  }

  function beginFlightCommand(key, cmdType, commandTaskId, ts) {
    const at = timestamp(ts);
    attachPendingFlightEndCommand(key, cmdType, commandTaskId, at);
    scheduleCommandAck({ key, taskId: commandTaskId, cmdType, taskKind: 'flight' });
  }

  function handleMappingAckTimeout(key, taskId, cmdType, ts) {
    const task = mappingTaskStore.get(taskId);
    if (!task || task.key !== key) return;
    if (cmdType === 'cmd_mapping') {
      timeoutCommand(task.startCommand, ts);
      failMappingTask(task, 'mapping_ack_timeout', 'UAV did not ACK cmd_mapping', ts);
      return;
    }
    if (cmdType === 'cmd_end_mapping') {
      timeoutCommand(task.endCommand, ts);
      emitTaskStatus(serializeMappingTask(task));
    }
  }

  function handleInspectAckTimeout(key, taskId, cmdType, ts) {
    const task = inspectTaskStateStore.get(taskId);
    if (!task || task.key !== key) return;
    if (cmdType === 'cmd_inspect') {
      timeoutCommand(task.startCommand, ts);
      failInspectTask(task, 'inspect_ack_timeout', 'UAV did not ACK cmd_inspect', ts);
    }
  }

  function recordCommandAckTimeout({ key, taskId, cmdType, taskKind, ts }) {
    try {
      const ev = recordFlightLogEvent({
        uavKey: key,
        type: flightLogEventTypes.cmd_ack_timeout,
        level: 'error',
        ts,
        taskId,
        payload: { cmdType, taskKind, timeoutMs: commandAckTimeoutMs },
      });
      if (ev) broadcastToClients({ type: 'flight_log_event', data: ev });
    } catch {
      // Flight logging is best effort.
    }
  }

  function onCommandAckTimeout({ key, taskId, cmdType, taskKind, ts }) {
    recordCommandAckTimeout({ key, taskId, cmdType, taskKind, ts });
    if (taskKind === 'mapping') handleMappingAckTimeout(key, taskId, cmdType, ts);
    if (taskKind === 'inspect') handleInspectAckTimeout(key, taskId, cmdType, ts);
    if (taskKind !== 'flight') return;
    handleFlightAckFailure({ key, taskId, cmdType, ts, isTimeout: true });
  }

  function onCommandAck({ key, cmdType, taskId, ok, reason, receivedAt }) {
    if (!cmdType || !taskId) return;
    clearCommandAck(key, cmdType, taskId);
    const at = timestamp(receivedAt);

    if (cmdType === 'route_file' || cmdType === 'gps_route_file' || cmdType === 'trajectory_file' || cmdType === 'rtk_config') return;
    if (cmdType === 'cmd_mapping') {
      const task = mappingTaskStore.get(taskId);
      if (!task || task.key !== key) return;
      acknowledgeCommand(task.startCommand, ok, reason, at);
      if (!ok) {
        failMappingTask(task, 'mapping_ack_rejected', reason || 'UAV rejected cmd_mapping', at);
      } else if (task.status === 'sent') {
        updateMappingTaskStatus(task, 'acknowledged', 'cmd_mapping_ack', at);
        if (task.runtime.missionState === 'mapping') {
          updateMappingTaskStatus(task, 'active', 'robot_state_mapping', at);
        } else {
          scheduleMappingActiveTimeout(task);
        }
      } else {
        emitTaskStatus(serializeMappingTask(task));
      }
      return;
    }
    if (cmdType === 'cmd_end_mapping') {
      const task = mappingTaskStore.get(taskId);
      if (!task || task.key !== key) return;
      if (!task.endCommand) task.endCommand = createCommandState(cmdType, taskId, at);
      acknowledgeCommand(task.endCommand, ok, reason, at);
      if (!ok) {
        emitTaskStatus(serializeMappingTask(task));
      } else {
        commitFlightEndCommand(task, 'mapping', cmdType, at);
      }
      return;
    }
    if (cmdType === 'cmd_inspect') {
      const task = inspectTaskStateStore.get(taskId);
      if (!task || task.key !== key) return;
      acknowledgeCommand(task.startCommand, ok, reason, at);
      if (!ok) {
        const code =
          reason === 'route_not_found' || reason === 'trajectory_not_found'
            ? reason
            : 'inspect_ack_rejected';
        failInspectTask(task, code, reason || 'UAV rejected cmd_inspect', at);
        return;
      }
      if (task.status !== 'active') updateInspectTaskStatus(task, 'acknowledged', 'cmd_inspect_ack', at);
      if (task.runtime.missionState === 'inspecting') {
        clearTimerField(task, 'activeTimer');
        updateInspectTaskStatus(task, 'active', 'robot_state_inspecting', at);
      } else {
        scheduleInspectActiveTimeout(task);
      }
      return;
    }
    if (cmdType !== 'cmd_return' && cmdType !== 'cmd_land') return;
    if (!ok) {
      handleFlightAckFailure({ key, taskId, cmdType, ts: at, ok, reason, isTimeout: false });
      return;
    }
    const mappingTaskId = mappingTasks.get(key);
    const mappingTask = mappingTaskId ? mappingTaskStore.get(mappingTaskId) : null;
    if (mappingTask?.endCommand?.taskId === taskId) {
      acknowledgeCommand(mappingTask.endCommand, ok, reason, at);
      commitFlightEndCommand(mappingTask, 'mapping', cmdType, at);
    }
    const inspectTaskId = currentInspectTaskId(key);
    const inspectTask = inspectTaskId ? inspectTaskStateStore.get(inspectTaskId) : null;
    if (inspectTask?.endCommand?.taskId === taskId) {
      acknowledgeCommand(inspectTask.endCommand, ok, reason, at);
      commitFlightEndCommand(inspectTask, 'inspect', cmdType, at);
    }
  }

  function shouldAwaitResultOnNoMission(task) {
    return Boolean(
      task &&
        IN_FLIGHT_TASK_STATUSES.has(task.status) &&
        task.status !== 'sent' &&
        task.status !== 'acknowledged',
    );
  }

  function handleRobotState({ key, data = {} }) {
    const at = timestamp(data.timestamp);
    const missionState = typeof data.mission_state === 'string' ? data.mission_state : '';
    const mappingTaskId = mappingTasks.get(key);
    const mappingTask = mappingTaskId ? mappingTaskStore.get(mappingTaskId) : null;
    if (mappingTask) {
      const inMapping = data.in_mapping === true;
      Object.assign(mappingTask.runtime, {
        inMapping,
        missionState: missionState || mappingTask.runtime.missionState,
        lastRobotStateAt: at,
      });
      if (missionState === 'no_mission') {
        if (!awaitResultAfterNoMission(mappingTask, 'mapping', at)) {
          mappingTask.runtime.inactiveAt = at;
          emitTaskStatus(serializeMappingTask(mappingTask));
        }
      } else if (missionState === 'mapping') {
        mappingTask.runtime.firstActiveAt = mappingTask.runtime.firstActiveAt || at;
        mappingTask.runtime.lastActiveAt = at;
        if (mappingTask.status === 'acknowledged') {
          clearTimerField(mappingTask, 'activeTimer');
          updateMappingTaskStatus(mappingTask, 'active', 'robot_state_mapping', at);
        } else {
          emitTaskStatus(serializeMappingTask(mappingTask));
        }
      } else {
        mappingTask.runtime.inactiveAt = at;
        emitTaskStatus(serializeMappingTask(mappingTask));
      }
    }

    const inspectTaskId = currentInspectTaskId(key);
    const inspectTask = inspectTaskId ? inspectTaskStateStore.get(inspectTaskId) : null;
    if (!inspectTask) return;
    const resolvedMissionState = missionState || inspectTask.runtime.missionState;
    Object.assign(inspectTask.runtime, {
      missionState: resolvedMissionState,
      inMapping: data.in_mapping === true,
      lastRobotStateAt: at,
    });
    if (missionState === 'no_mission') {
      if (!awaitResultAfterNoMission(inspectTask, 'inspect', at)) {
        inspectTask.runtime.inactiveAt = at;
        emitTaskStatus(serializeInspectTask(inspectTask));
      }
    } else if (resolvedMissionState === 'inspecting') {
      inspectTask.runtime.firstActiveAt = inspectTask.runtime.firstActiveAt || at;
      inspectTask.runtime.lastActiveAt = at;
      if (inspectTask.status === 'acknowledged') {
        clearTimerField(inspectTask, 'activeTimer');
        updateInspectTaskStatus(inspectTask, 'active', 'robot_state_inspecting', at);
      } else {
        emitTaskStatus(serializeInspectTask(inspectTask));
      }
    } else {
      inspectTask.runtime.inactiveAt = at;
      emitTaskStatus(serializeInspectTask(inspectTask));
    }
  }

  function handleInspectResult({ key, taskId, process, timestamp: at }) {
    const task = inspectTaskStateStore.get(taskId);
    if (!task || task.key !== key) return false;
    const status = taskStatusFromResultProcess(process);
    if (!status) {
      failInspectTask(task, 'invalid_result_process', `Invalid inspect_result process: ${String(process)}`, at);
    } else if (status === 'failed') {
      failInspectTask(task, 'inspect_result_failed', 'UAV reported inspect_result=failed', at);
    } else {
      finishInspectTask(task, status, 'inspect_result', at);
    }
    return true;
  }

  function handleMappingResult({ key, taskId, process, timestamp: at }) {
    const task = mappingTaskStore.get(taskId);
    if (!task || task.key !== key) return false;
    if (process === 'success') {
      void finishMappingTask(task, 'mapping_result', at);
    } else if (process === 'cancelled') {
      void cancelMappingTask(task, 'mapping_result', at);
    } else if (process === 'failed') {
      failMappingTask(task, 'mapping_result_failed', 'UAV reported mapping_result=failed', at);
    } else {
      failMappingTask(task, 'invalid_result_process', `Invalid mapping_result process: ${String(process)}`, at);
    }
    return true;
  }

  function getMappingTask(taskId) {
    return mappingTaskStore.get(String(taskId || '')) || null;
  }

  function getInspectTask(taskId) {
    return inspectTaskStateStore.get(String(taskId || '')) || null;
  }

  function getMappingTaskId(key) {
    return mappingTasks.get(key) || null;
  }

  function resolveTaskId(key, explicitTaskId) {
    return explicitTaskId || currentInspectTaskId(key) || mappingTasks.get(key) || null;
  }

  function updatePointcloudStats(taskId, ts) {
    const task = getInspectTask(taskId) || getMappingTask(taskId);
    if (!task) return null;
    const at = timestamp(ts);
    task.pointcloud.firstChunkAt = task.pointcloud.firstChunkAt || at;
    task.pointcloud.lastChunkAt = at;
    task.pointcloud.chunkCount += 1;
    emitTaskStatus(task.mapName !== undefined ? serializeMappingTask(task) : serializeInspectTask(task));
    return task.pointcloud;
  }

  function isBusyTaskStatus(status) {
    return IN_FLIGHT_TASK_STATUSES.has(String(status || ''));
  }

  function getUavBusyInfo(key) {
    const mappingTaskId = mappingTasks.get(key);
    const mappingTask = mappingTaskId ? mappingTaskStore.get(mappingTaskId) : null;
    if (mappingTask && isBusyTaskStatus(mappingTask.status)) {
      return { busy: true, reason: 'mapping', taskId: mappingTaskId, status: mappingTask.status };
    }
    const inspectTaskId = currentInspectTaskId(key);
    const inspectTask = inspectTaskId ? inspectTaskStateStore.get(inspectTaskId) : null;
    if (inspectTask && isBusyTaskStatus(inspectTask.status)) {
      return { busy: true, reason: 'inspect', taskId: inspectTaskId, status: inspectTask.status };
    }
    return { busy: false };
  }

  function clearUav(key) {
    mappingTasks.delete(key);
    activeInspectTasks.delete(key);
  }

  function reset() {
    for (const task of mappingTaskStore.values()) clearAllTaskTimers(task);
    for (const task of inspectTaskStateStore.values()) clearAllTaskTimers(task);
    mappingTasks.clear();
    mappingTaskStore.clear();
    inspectTaskStateStore.clear();
    activeInspectTasks.clear();
    stopTimeoutMsOverride = null;
  }

  function dispose() {
    reset();
  }

  function setStopTimeoutMs(ms) {
    stopTimeoutMsOverride = ms;
  }

  function clearStopTimeoutOverride() {
    stopTimeoutMsOverride = null;
  }

  return {
    createMappingTask,
    createInspectTask,
    beginMappingEnd,
    beginFlightCommand,
    onCommandAck,
    onCommandAckTimeout,
    handleRobotState,
    handleInspectResult,
    handleMappingResult,
    getMappingTask,
    getInspectTask,
    getMappingTaskId,
    resolveTaskId,
    updatePointcloudStats,
    serializeMappingTask,
    serializeInspectTask,
    getUavBusyInfo,
    clearUav,
    reset,
    dispose,
    setStopTimeoutMs,
    clearStopTimeoutOverride,
  };
}

module.exports = {
  createTaskOrchestrator,
};
