import React from 'react'

export type UiModalProps = {
  open: boolean
  backdropClassName: string
  panelClassName: string
  children: React.ReactNode
  role?: React.AriaRole
  ariaModal?: boolean
  'aria-labelledby'?: string
  'aria-label'?: string
  /** 点击遮罩层（非面板区域）时触发，例如关闭弹窗 */
  onBackdropClick?: () => void
}

/**
 * 通用模态：外层遮罩 + 内层面板。样式由调用方传入 className，沿用各页现有 CSS。
 */
export function UiModal({
  open,
  backdropClassName,
  panelClassName,
  children,
  role,
  ariaModal,
  'aria-labelledby': ariaLabelledBy,
  'aria-label': ariaLabel,
  onBackdropClick,
}: UiModalProps) {
  if (!open) return null

  return (
    <div
      className={backdropClassName}
      role={role}
      {...(ariaModal !== undefined ? { 'aria-modal': ariaModal } : {})}
      {...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {})}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onBackdropClick?.()
      }}
    >
      <div className={panelClassName}>{children}</div>
    </div>
  )
}
