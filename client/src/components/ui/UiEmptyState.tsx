import React from 'react'
import './uiPrimitives.css'

export type UiEmptyStateProps = {
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  centered?: boolean
  overlay?: boolean
  subtle?: boolean
  className?: string
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/** Empty / loading / unavailable message with optional next-step guidance. */
export function UiEmptyState({
  title,
  description,
  action,
  centered = false,
  overlay = false,
  subtle = false,
  className,
}: UiEmptyStateProps) {
  return (
    <div
      className={joinClass(
        'ui-empty-state',
        centered && 'ui-empty-state--centered',
        overlay && 'ui-empty-state--overlay',
        overlay && subtle && 'ui-empty-state--subtle',
        className,
      )}
      role="status"
    >
      <p className="ui-empty-state__title">{title}</p>
      {description != null && <p className="ui-empty-state__description">{description}</p>}
      {action != null && <div className="ui-empty-state__action">{action}</div>}
    </div>
  )
}
