import React from 'react'
import type { VideoCamera } from '../../hooks/useVideoStream'
import './UiVideoPlaceholder.css'

export type UiVideoPlaceholderProps = {
  wrapperClassName: string
  videoRef: React.RefObject<HTMLVideoElement | null>
  infraredVideoRef?: React.RefObject<HTMLVideoElement | null>
  camera?: VideoCamera
  onCameraChange?: (camera: VideoCamera) => void
  videoClassName: string
  /** 为 true 时显示占位层（例如无视频流地址） */
  showPlaceholder: boolean
  placeholderClassName: string
  placeholderText: React.ReactNode
  /** 点击外层容器（例如 PiP 小窗切换主视图） */
  onWrapperClick?: () => void
  wrapperAriaLabel?: string
}

/**
 * 视频区域：外层容器 + 原生 video + 无流时的占位层。样式由调用方传入 className。
 */
export function UiVideoPlaceholder({
  wrapperClassName,
  videoRef,
  infraredVideoRef,
  camera = 'visible',
  onCameraChange,
  videoClassName,
  showPlaceholder,
  placeholderClassName,
  placeholderText,
  onWrapperClick,
  wrapperAriaLabel,
}: UiVideoPlaceholderProps) {
  return (
    <div
      className={wrapperClassName}
      onClick={onWrapperClick}
      onKeyDown={
        onWrapperClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onWrapperClick()
              }
            }
          : undefined
      }
      role={onWrapperClick ? 'button' : undefined}
      tabIndex={onWrapperClick ? 0 : undefined}
      aria-label={wrapperAriaLabel}
    >
      <div className="ui-camera-video-stack">
        <video
          ref={videoRef}
          className={`${videoClassName}${camera === 'visible' ? '' : ' is-inactive'}`}
          autoPlay
          muted
          playsInline
          disablePictureInPicture
        />
        {infraredVideoRef && (
          <video
            ref={infraredVideoRef}
            className={`${videoClassName}${camera === 'infrared' ? '' : ' is-inactive'}`}
            autoPlay
            muted
            playsInline
            disablePictureInPicture
          />
        )}
      </div>
      {showPlaceholder && <div className={placeholderClassName}>{placeholderText}</div>}
      {infraredVideoRef && onCameraChange && (
        <div
          className="ui-camera-toggle"
          role="group"
          aria-label="切换可见光或红外"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <button type="button" aria-pressed={camera === 'visible'} onClick={() => onCameraChange('visible')}>
            可见光
          </button>
          <button type="button" aria-pressed={camera === 'infrared'} onClick={() => onCameraChange('infrared')}>
            红外
          </button>
        </div>
      )}
    </div>
  )
}
