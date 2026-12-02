import { useEffect, useRef } from 'react'
import { createPcdBinaryDecoder, type PcdBinaryDecoder } from '../pointcloud/pcdDecoder'

/**
 * 页面级 PCD 解码器。创建与 dispose 都在 effect 中配对，避免 StrictMode
 * 「render 创建 + effect cleanup dispose」后 ref 变 null、实时点云静默丢弃。
 */
export function usePcdBinaryDecoder() {
  const ref = useRef<PcdBinaryDecoder | null>(null)

  useEffect(() => {
    const decoder = createPcdBinaryDecoder()
    ref.current = decoder
    return () => {
      decoder.dispose()
      if (ref.current === decoder) ref.current = null
    }
  }, [])

  return ref
}
