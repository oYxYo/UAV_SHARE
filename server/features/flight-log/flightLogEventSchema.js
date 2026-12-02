/**
 * FlightLogEventSchema (MVP)
 *
 * - Major-only diff 字段集合（用于 robot_state -> uav_state_change）
 * - 事件类型（type 字段）
 *
 * 说明：
 * - server 端落盘/返回的事件结构尽量宽松（payload 为对象），避免频繁 schema 演进时破坏兼容。
 * - 前端按 type 和 payload 中的关键字段展示。
 */

const FLIGHT_LOG_EVENT_TYPES = {
  cmd_sent: 'cmd_sent',
  cmd_ack: 'cmd_ack',
  cmd_ack_timeout: 'cmd_ack_timeout',
  inspect_result: 'inspect_result',
  mapping_result: 'mapping_result',
  uav_alert: 'uav_alert',
  task_status_changed: 'task_status_changed',
  task_failed: 'task_failed',
  uav_state_change: 'uav_state_change',
}

const MAJOR_ONLY_ROBOT_STATE_FIELDS = [
  // 任务/阶段
  'mission_state',
  // 定位相关
  'loc_mode',
  // 飞行模式
  'flight_mode',
  // 业务阶段
  'in_record',
  'in_mapping',
  // 低电量与灯光：可能影响行为或交互
  'low_battery_mode',
  'light_intensity',
]

module.exports = {
  FLIGHT_LOG_EVENT_TYPES,
  MAJOR_ONLY_ROBOT_STATE_FIELDS,
}

