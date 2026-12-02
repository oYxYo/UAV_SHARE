export type RobotStateWire = {
  serialNumber?: string
  ip: string
  /** 当前连接端点端口（展示/兼容；认机用 serialNumber） */
  port?: string
  battery: number
  loc_mode: string
  flight_mode?: 'unready' | 'ready' | 'manual' | 'auto' | string
  mission_state: string
  in_record: boolean
  in_mapping: boolean
  low_battery_mode?: 'return' | 'land'
  light_intensity?: number
  gps?: {
    longitude: number
    latitude: number
    heightEllipsoidM: number
    status: 'no_fix' | 'gps' | 'rtk_float' | 'rtk_fixed' | string
  }
  timestamp: string
}

export type RobotPositionWire = {
  serialNumber?: string
  ip: string
  /** 当前连接端点端口（展示/兼容；认机用 serialNumber） */
  port?: string
  pos: [number, number, number]
  quat: [number, number, number, number]
  vel: [number, number, number]
  timestamp: string
}

