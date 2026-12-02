import React from 'react'
import './uiPrimitives.css'

export type UiPageHeaderProps = {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
  className?: string
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/** Page title row with optional description, actions, and extra toolbar slot. */
export function UiPageHeader({ title, description, actions, children, className }: UiPageHeaderProps) {
  return (
    <header className={joinClass('ui-page-header', className)}>
      <div className="ui-page-header__main">
        <h1 className="ui-page-header__title">{title}</h1>
        {description != null && description !== false && (
          <p className="ui-page-header__description">{description}</p>
        )}
      </div>
      {actions != null && <div className="ui-page-header__actions">{actions}</div>}
      {children != null && <div className="ui-page-header__extra">{children}</div>}
    </header>
  )
}
