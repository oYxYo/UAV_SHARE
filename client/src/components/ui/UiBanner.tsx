import React from 'react'

export type UiBannerProps = {
  open: boolean
  className: string
  title?: React.ReactNode
  titleClassName?: string
  children?: React.ReactNode
}

/**
 * 通用提示条：根容器 + 可选标题 + 内容区。样式由调用方传入 className。
 */
export function UiBanner({ open, className, title, titleClassName, children }: UiBannerProps) {
  if (!open) return null

  return (
    <div className={className}>
      {title != null && titleClassName != null && <div className={titleClassName}>{title}</div>}
      {children}
    </div>
  )
}
