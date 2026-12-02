'use strict';

const protocol = require('../../../shared/taskProtocol.json');

const TASK_STATUSES = new Set(protocol.taskStatuses);
const IN_FLIGHT_TASK_STATUSES = new Set(protocol.inFlightTaskStatuses);
const TERMINAL_TASK_STATUSES = new Set(protocol.terminalTaskStatuses);
const COMMAND_STATUSES = new Set(protocol.commandStatuses);
const RESULT_PROCESSES = new Set(protocol.resultProcesses);

function isTaskStatus(value) {
  return TASK_STATUSES.has(value);
}

function isInFlightTaskStatus(value) {
  return IN_FLIGHT_TASK_STATUSES.has(value);
}

function isTerminalTaskStatus(value) {
  return TERMINAL_TASK_STATUSES.has(value);
}

function isResultProcess(value) {
  return RESULT_PROCESSES.has(value);
}

function taskStatusFromResultProcess(process) {
  if (process === 'success') return 'succeeded';
  if (process === 'failed') return 'failed';
  if (process === 'cancelled') return 'cancelled';
  return null;
}

module.exports = {
  TASK_STATUSES,
  IN_FLIGHT_TASK_STATUSES,
  TERMINAL_TASK_STATUSES,
  COMMAND_STATUSES,
  RESULT_PROCESSES,
  isTaskStatus,
  isInFlightTaskStatus,
  isTerminalTaskStatus,
  isResultProcess,
  taskStatusFromResultProcess,
};
