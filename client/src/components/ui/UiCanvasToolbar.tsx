import React from 'react'
import './uiPrimitives.css'

export type UiCanvasToolbarProps = {
  children: React.ReactNode
  className?: string
  'aria-label'?: string
  leading?: React.ReactNode
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/**
 * Compact toolbar for spatial canvas edges.
 * Does not wrap or mount the WebGL canvas — only chrome around it.
 */
export function UiCanvasToolbar({
  children,
  className,
  'aria-label': ariaLabel = '画布工具',
  leading,
}: UiCanvasToolbarProps) {
  return (
    <div className={joinClass('ui-canvas-toolbar', className)} role="toolbar" aria-label={ariaLabel}>
      {leading != null && <div className="ui-canvas-toolbar__leading">{leading}</div>}
      <div className="ui-canvas-toolbar__actions">{children}</div>
    </div>
  )
}
