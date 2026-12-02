import type { RobotStateWire } from '../types/robot'

const normalize = (v: unknown) => String(v ?? '').trim().toLowerCase()

/** 建图 / 巡检任务下发（与协议 `flight_mode` 约束一致） */
export type UavTaskKind = 'mapping' | 'inspect'

export function getUavTaskDisabledReason(
  robotState: Pick<RobotStateWire, 'flight_mode' | 'loc_mode'> | null | undefined,
  taskKind: UavTaskKind = 'mapping',
) {
  if (!robotState) return null
  const flightStatus = normalize(robotState.flight_mode)
  const locMode = normalize(robotState.loc_mode)

  if (locMode === 'unlock') return 'UAV 当前 loc_mode=Unlock，无法下发任务'
  if (locMode === 'lost') return 'UAV 当前 loc_mode=Lost，无法下发任务'

  if (flightStatus === 'unready') {
    return taskKind === 'inspect'
      ? 'UAV 当前 flight_mode=unready，无法下发巡检任务'
      : 'UAV 当前 flight_mode=unready，无法下发建图任务'
  }

  if (taskKind === 'inspect' && (flightStatus === 'manual' || flightStatus === 'auto')) {
    return `UAV 当前 flight_mode=${flightStatus}，无法下发巡检任务`
  }

  return null
}
