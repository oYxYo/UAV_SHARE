import { useEffect, useRef } from 'react'

type UavConnStatus = 'connecting' | 'success' | 'failed'

/**
 * UAV 从非 success 重新变为 success（重连成功）时清除页面上的指令错误提示，
 * 避免 ACK 失败/超时文案在断线重连后仍残留。
 */
export function useClearErrorOnUavReconnect(
  uavStatus: UavConnStatus,
  clearError: (value: null) => void,
): void {
  const prevStatusRef = useRef(uavStatus)

  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = uavStatus
    if (uavStatus === 'success' && prev !== 'success') {
      clearError(null)
    }
  }, [uavStatus, clearError])
}
