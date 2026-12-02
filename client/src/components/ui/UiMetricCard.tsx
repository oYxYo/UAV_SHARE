import React from 'react'
import './uiPrimitives.css'

export type UiMetricCardProps = {
  label: React.ReactNode
  value: React.ReactNode
  hint?: React.ReactNode
  className?: string
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/** Compact metric tile for denser workbench summaries. */
export function UiMetricCard({ label, value, hint, className }: UiMetricCardProps) {
  return (
    <div className={joinClass('ui-metric-card', className)}>
      <p className="ui-metric-card__label">{label}</p>
      <p className="ui-metric-card__value">{value}</p>
      {hint != null && <p className="ui-metric-card__hint">{hint}</p>}
    </div>
  )
}
