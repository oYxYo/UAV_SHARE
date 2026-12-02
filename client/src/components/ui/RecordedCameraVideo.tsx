import { useEffect, useRef, useState } from 'react'
import type { VideoCamera } from '../../hooks/useVideoStream'
import './UiVideoPlaceholder.css'

type Props = {
  visibleSrc: string
  infraredSrc: string
  visibleAvailable?: boolean
  infraredAvailable?: boolean
  className?: string
  videoClassName?: string
  reloadToken?: number
  onCameraChange?: (camera: VideoCamera) => void
  onVisibleLoaded?: () => void
  onVisibleError?: () => void
  onInfraredLoaded?: () => void
  onInfraredError?: () => void
}

export function RecordedCameraVideo({
  visibleSrc,
  infraredSrc,
  visibleAvailable = true,
  infraredAvailable = true,
  className,
  videoClassName,
  reloadToken = 0,
  onCameraChange,
  onVisibleLoaded,
  onVisibleError,
  onInfraredLoaded,
  onInfraredError,
}: Props) {
  const [camera, setCamera] = useState<VideoCamera>(visibleAvailable ? 'visible' : 'infrared')
  const [visibleMissing, setVisibleMissing] = useState(false)
  const [infraredMissing, setInfraredMissing] = useState(false)
  const onCameraChangeRef = useRef(onCameraChange)
  onCameraChangeRef.current = onCameraChange

  useEffect(() => {
    setCamera(visibleAvailable ? 'visible' : 'infrared')
    setVisibleMissing(false)
    setInfraredMissing(false)
  }, [visibleSrc, infraredSrc, visibleAvailable, infraredAvailable, reloadToken])

  useEffect(() => {
    onCameraChangeRef.current?.(camera)
  }, [camera])

  const visibleGone = !visibleAvailable || visibleMissing
  const infraredGone = !infraredAvailable || infraredMissing
  const activeGone = camera === 'visible' ? visibleGone : infraredGone
  const activeSrc = camera === 'infrared' ? infraredSrc : visibleSrc

  return (
    <div className={`ui-recorded-camera ${className || ''}`}>
      <div className="ui-camera-toggle" role="group" aria-label="切换可见光或红外">
        <button
          type="button"
          aria-pressed={camera === 'visible'}
          disabled={visibleGone}
          title={visibleGone ? '没有可见光录像' : undefined}
          onClick={() => setCamera('visible')}
        >
          可见光
        </button>
        <button
          type="button"
          aria-pressed={camera === 'infrared'}
          disabled={infraredGone}
          title={infraredGone ? '没有红外录像' : undefined}
          onClick={() => setCamera('infrared')}
        >
          红外
        </button>
      </div>
      {activeGone ? (
        <p className="map-route-hint">{camera === 'infrared' ? '没有红外录像' : '没有可见光录像'}</p>
      ) : (
        <video
          key={`${camera}-${activeSrc}-${reloadToken}`}
          className={videoClassName || undefined}
          src={activeSrc}
          controls
          preload="metadata"
          onLoadedData={camera === 'infrared' ? onInfraredLoaded : onVisibleLoaded}
          onError={() => {
            if (camera === 'infrared') {
              setInfraredMissing(true)
              onInfraredError?.()
            } else {
              setVisibleMissing(true)
              onVisibleError?.()
            }
          }}
        />
      )}
    </div>
  )
}
