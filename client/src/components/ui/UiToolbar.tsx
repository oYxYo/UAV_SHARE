import React from 'react'

export type UiToolbarProps = {
  className: string
  children: React.ReactNode
  role?: React.AriaRole
  'aria-label'?: string
}

/** 底部或其它横向操作条容器 */
export function UiToolbar({ className, children, role, 'aria-label': ariaLabel }: UiToolbarProps) {
  return (
    <div className={className} role={role} aria-label={ariaLabel}>
      {children}
    </div>
  )
}

export type UiToolbarButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>

/** 工具条内按钮：默认 type="button"，避免在表单中误提交 */
export function UiToolbarButton({ type = 'button', ...rest }: UiToolbarButtonProps) {
  return <button type={type} {...rest} />
}
