import React from 'react'
import './uiPrimitives.css'

export type UiPanelProps = {
  title?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
  className?: string
  as?: 'article' | 'section' | 'div' | 'aside'
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/**
 * Surface panel with optional head (title / meta / actions).
 * Business content stays in children — no data fetching here.
 */
export function UiPanel({
  title,
  meta,
  actions,
  children,
  className,
  as: Tag = 'article',
}: UiPanelProps) {
  const hasHead = title != null || meta != null || actions != null

  return (
    <Tag className={joinClass('ui-panel', className)}>
      {hasHead && (
        <div className="ui-panel__head">
          {title != null && <h3 className="ui-panel__title">{title}</h3>}
          {meta != null && <span className="ui-panel__meta">{meta}</span>}
          {actions != null && <div className="ui-panel__actions">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  )
}
