import React from 'react'

export type UiInlineNoticeProps = {
  open: boolean
  /** 根节点 class（如 inspect-draft-notice） */
  rootClassName: string
  message: React.ReactNode
  dismissLabel?: string
  dismissClassName: string
  onDismiss: () => void
}

/**
 * 行内提示条：文案 + 右侧关闭/确认按钮。样式由调用方传入 className。
 */
export function UiInlineNotice({
  open,
  rootClassName,
  message,
  dismissLabel = '知道了',
  dismissClassName,
  onDismiss,
}: UiInlineNoticeProps) {
  if (!open) return null

  return (
    <div className={rootClassName}>
      <span>{message}</span>
      <button type="button" className={dismissClassName} onClick={onDismiss}>
        {dismissLabel}
      </button>
    </div>
  )
}
