import React from 'react'

export type UiTextAlertProps = {
  open: boolean
  className: string
  children: React.ReactNode
}

/** 简单文本警示/错误块：仅控制显示，样式沿用 className */
export function UiTextAlert({ open, className, children }: UiTextAlertProps) {
  if (!open) return null
  return <div className={className}>{children}</div>
}

