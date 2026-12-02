import React from 'react'
import './uiPrimitives.css'

/** Semantic status tones used across workbench pages. */
export type UiStatusTone = 'running' | 'success' | 'warning' | 'danger' | 'offline' | 'neutral'

export type UiStatusBadgeProps = {
  tone?: UiStatusTone
  children: React.ReactNode
  withDot?: boolean
  className?: string
  title?: string
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/** Status label with text + optional dot — color is never the only signal. */
export function UiStatusBadge({
  tone = 'neutral',
  children,
  withDot = true,
  className,
  title,
}: UiStatusBadgeProps) {
  return (
    <span
      className={joinClass('ui-status-badge', `ui-status-badge--${tone}`, className)}
      title={title}
    >
      {withDot && <span className="ui-status-badge__dot" aria-hidden="true" />}
      {children}
    </span>
  )
}
