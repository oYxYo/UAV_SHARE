export type FlightLogEventType = 'cmd_sent' | 'inspect_result' | 'mapping_result' | 'uav_state_change' | 'uav_alert'

export type RobotMajorState = {
  mission_state: string
  loc_mode: string
  flight_mode?: 'unready' | 'ready' | 'manual' | 'auto' | string
  in_record: boolean
  in_mapping: boolean
  low_battery_mode?: 'return' | 'land'
  light_intensity?: number
}

export type FlightLogEventBase = {
  id: string
  uavKey: string // serialNumber (SN)
  type: FlightLogEventType
  ts: string
  serverReceivedAt?: string
  taskId?: string
  level?: 'info' | 'warn' | 'error'
  payload?: Record<string, unknown>
}

export type FlightLogEvent = FlightLogEventBase

