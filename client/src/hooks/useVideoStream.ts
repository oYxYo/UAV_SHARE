import { useCallback, useEffect, useRef, useState } from 'react'
import { getLatestVideoStreams } from '../api/uav'
import { rewriteVideoStreamUrl } from '../video/videoStreamUrl'
import { playWhep } from '../video/whepPlayer'
import { matchesUavSerial } from '../uav/matchUav'

type WsApi = ReturnType<typeof import('../ws/WsProvider').useWs>

type VideoStreamStatus = 'connecting' | 'ready' | 'failed'

export type VideoCamera = 'visible' | 'infrared'

type VideoStreamResponse = {
  serialNumber?: string
  ip: string
  port: string
  success: boolean
  URL?: string
  streamStatus?: VideoStreamStatus | string
  camera?: string
}

type CameraStream = {
  url: string | null
  status: VideoStreamStatus | null
}

type Options = {
  enabled?: boolean
  restoreLatestOnEnable?: boolean
  acceptWsResponse?: (data: VideoStreamResponse) => boolean
  infraredVideoRef?: React.RefObject<HTMLVideoElement | null>
}

const EMPTY_STREAMS: Record<VideoCamera, CameraStream> = {
  visible: { url: null, status: null },
  infrared: { url: null, status: null },
}

function normalizeCamera(camera: unknown): VideoCamera {
  return camera === 'infrared' ? 'infrared' : 'visible'
}

export function useVideoStream(
  ws: WsApi,
  uav: { serialNumber?: string; ip: string; port: string } | undefined,
  videoRef: React.RefObject<HTMLVideoElement | null>,
  options?: Options,
) {
  const enabled = options?.enabled ?? true
  const restoreLatestOnEnable = options?.restoreLatestOnEnable ?? false
  const serialNumber = uav?.serialNumber
  const uavIp = uav?.ip
  const uavPort = uav?.port
  const infraredVideoRef = options?.infraredVideoRef

  const [camera, setCamera] = useState<VideoCamera>('visible')
  const [streams, setStreams] = useState<Record<VideoCamera, CameraStream>>(EMPTY_STREAMS)
  const acceptRef = useRef(options?.acceptWsResponse)
  acceptRef.current = options?.acceptWsResponse

  const setCameraUrl = useCallback((nextCamera: VideoCamera, url: string | null, status?: VideoStreamStatus | null) => {
    setStreams((prev) => ({
      ...prev,
      [nextCamera]: {
        url: url ? rewriteVideoStreamUrl(url) : null,
        status: status === undefined ? prev[nextCamera].status : status,
      },
    }))
  }, [])

  const setVideoWsUrl = useCallback(
    (url: string | null) => {
      if (!url) {
        setStreams(EMPTY_STREAMS)
        setCamera('visible')
        return
      }
      setCameraUrl('visible', url)
    },
    [setCameraUrl],
  )

  const applyCameraStreams = useCallback(
    (next: { visible?: string | null; infrared?: string | null }) => {
      setStreams((prev) => ({
        visible: {
          ...prev.visible,
          url: next.visible ? rewriteVideoStreamUrl(next.visible) : next.visible === null ? null : prev.visible.url,
        },
        infrared: {
          ...prev.infrared,
          url: next.infrared ? rewriteVideoStreamUrl(next.infrared) : next.infrared === null ? null : prev.infrared.url,
        },
      }))
    },
    [],
  )

  useEffect(() => {
    if (!enabled || !uavIp || !uavPort) return
    const off = ws.subscribe('video_stream_response', (msg) => {
      const data = msg.data as VideoStreamResponse
      if (!data) return
      const bySn = serialNumber ? matchesUavSerial(data, serialNumber) : false
      const byEp = data.ip === uavIp && String(data.port) === String(uavPort)
      if (!bySn && !byEp) return
      if (!data.success || !data.URL) return
      const accept = acceptRef.current
      if (accept && !accept(data)) return
      const nextCamera = normalizeCamera(data.camera)
      const nextStatus =
        data.streamStatus === 'connecting' || data.streamStatus === 'ready' || data.streamStatus === 'failed'
          ? data.streamStatus
          : null
      setCameraUrl(nextCamera, String(data.URL), nextStatus)
    })
    return () => off()
  }, [enabled, serialNumber, uavIp, uavPort, setCameraUrl, ws])

  useEffect(() => {
    if (!enabled || !uavIp || !uavPort) {
      setStreams(EMPTY_STREAMS)
      setCamera('visible')
      return
    }
    if (!restoreLatestOnEnable) return
    void getLatestVideoStreams({ ip: uavIp, port: String(uavPort) })
      .then((latest) => {
        if (!latest) return
        applyCameraStreams({
          visible: latest.visible,
          infrared: latest.infrared,
        })
      })
      .catch(() => {})
  }, [enabled, uavIp, uavPort, restoreLatestOnEnable, applyCameraStreams])

  useEffect(() => {
    const url = streams.visible.url
    const video = videoRef.current
    if (!url || !video) return
    const ac = new AbortController()
    void playWhep(video, url, ac.signal).catch(() => {})
    return () => {
      ac.abort()
      video.srcObject = null
    }
  }, [streams.visible.url, videoRef])

  useEffect(() => {
    const url = streams.infrared.url
    const video = infraredVideoRef?.current
    if (!url || !video) return
    const ac = new AbortController()
    void playWhep(video, url, ac.signal).catch(() => {})
    return () => {
      ac.abort()
      video.srcObject = null
    }
  }, [streams.infrared.url, infraredVideoRef])

  const active = streams[camera]

  return {
    camera,
    setCamera,
    streams,
    videoWsUrl: active.url,
    setVideoWsUrl,
    applyCameraStreams,
    streamStatus: active.status,
  }
}

export function videoStreamPlaceholder(
  streamStatus: VideoStreamStatus | null,
  hasUrl: boolean,
): { show: boolean; text: string } {
  if (streamStatus === 'connecting') return { show: true, text: '正在连接视频…' }
  if (streamStatus === 'failed') return { show: !hasUrl, text: '视频连接失败' }
  return { show: !hasUrl, text: '等待视频流…' }
}
