import React from 'react'
import { UiStatusBadge, type UiStatusTone } from './UiStatusBadge'

/** Shared low-battery threshold for header badges across workbench pages. */
export const UAV_BATTERY_WARNING_PERCENT = 20

export function uavBatteryTone(battery: number | undefined | null): UiStatusTone {
  if (battery == null || !Number.isFinite(battery)) return 'neutral'
  if (battery < UAV_BATTERY_WARNING_PERCENT) return 'warning'
  return 'success'
}

export function formatUavBatteryLabel(battery: number | undefined | null): string {
  if (battery == null || !Number.isFinite(battery)) return '电量 --'
  return `电量 ${battery.toFixed(1)}%`
}

export type UiBatteryBadgeProps = {
  battery: number | undefined | null
  className?: string
}

/** Header battery badge: success ≥20%, warning &lt;20%, neutral when unknown. */
export function UiBatteryBadge({ battery, className }: UiBatteryBadgeProps) {
  const label = formatUavBatteryLabel(battery)
  const title = battery == null || !Number.isFinite(battery) ? '电量未知' : label
  return (
    <UiStatusBadge tone={uavBatteryTone(battery)} title={title} className={className}>
      {label}
    </UiStatusBadge>
  )
}
