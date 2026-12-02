function waitIceGatheringComplete(pc: RTCPeerConnection, timeoutMs = 4000, signal?: AbortSignal): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', onState)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', onState)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    pc.addEventListener('icegatheringstatechange', onState)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

function isRetryableStatus(status: number): boolean {
  return status === 404 || status === 408 || status === 409 || status >= 500
}

async function waitUntilPlaybackLost(
  pc: RTCPeerConnection,
  signal: AbortSignal | undefined,
  disconnectGraceMs = 3000,
): Promise<void> {
  if (signal?.aborted) return
  await new Promise<void>((resolve) => {
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (graceTimer) clearTimeout(graceTimer)
      pc.removeEventListener('iceconnectionstatechange', onChange)
      pc.removeEventListener('connectionstatechange', onChange)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const onChange = () => {
      const ice = pc.iceConnectionState
      const conn = pc.connectionState
      if (ice === 'failed' || conn === 'failed' || ice === 'closed' || conn === 'closed') {
        finish()
        return
      }
      if (ice === 'disconnected' || conn === 'disconnected') {
        if (!graceTimer) graceTimer = setTimeout(finish, disconnectGraceMs)
        return
      }
      if (graceTimer) {
        clearTimeout(graceTimer)
        graceTimer = null
      }
    }
    pc.addEventListener('iceconnectionstatechange', onChange)
    pc.addEventListener('connectionstatechange', onChange)
    signal?.addEventListener('abort', finish, { once: true })
    onChange()
  })
}

type LiveSession = {
  pc: RTCPeerConnection
  resourceUrl: string | null
}

async function closeSession(session: LiveSession | null, video: HTMLVideoElement) {
  if (!session) {
    video.srcObject = null
    return
  }
  session.pc.ontrack = null
  try {
    if (session.resourceUrl) {
      await fetch(session.resourceUrl, { method: 'DELETE' })
    }
  } catch {
    /* ignore */
  }
  try {
    session.pc.close()
  } catch {
    /* ignore */
  }
  video.srcObject = null
}

async function negotiateWhep(
  pc: RTCPeerConnection,
  whepUrl: string,
  offerSdp: string,
  signal?: AbortSignal,
): Promise<string | null> {
  while (!signal?.aborted) {
    let res: Response
    try {
      res = await fetch(whepUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: offerSdp,
        signal,
      })
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err
      await sleep(1000, signal)
      continue
    }
    if (res.ok) {
      const answer = await res.text()
      const location = res.headers.get('Location')
      await pc.setRemoteDescription({ type: 'answer', sdp: answer })
      return location ? new URL(location, whepUrl).toString() : null
    }
    if (isRetryableStatus(res.status)) {
      await sleep(1000, signal)
      continue
    }
    await sleep(2000, signal)
  }
  throw new DOMException('Aborted', 'AbortError')
}

async function runLiveSession(
  video: HTMLVideoElement,
  whepUrl: string,
  signal?: AbortSignal,
): Promise<void> {
  const pc = new RTCPeerConnection({ iceServers: [] })
  const session: LiveSession = { pc, resourceUrl: null }
  pc.addTransceiver('video', { direction: 'recvonly' })
  pc.ontrack = (event) => {
    const [stream] = event.streams
    video.srcObject = stream || new MediaStream([event.track])
    void video.play().catch(() => {})
  }

  try {
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    await waitIceGatheringComplete(pc, 4000, signal)
    const sdp = pc.localDescription?.sdp
    if (!sdp) throw new Error('whep_missing_offer')
    session.resourceUrl = await negotiateWhep(pc, whepUrl, sdp, signal)
    await waitUntilPlaybackLost(pc, signal)
  } finally {
    await closeSession(session, video)
  }
}

export type WhepPlayback = {
  close: () => Promise<void>
}

/**
 * Play a MediaMTX WHEP endpoint until aborted.
 * 404 / 5xx / 断流会一直重试；离开页面时通过 AbortSignal 停止。
 */
export async function playWhep(
  video: HTMLVideoElement,
  whepUrl: string,
  signal?: AbortSignal,
): Promise<WhepPlayback> {
  const run = (async () => {
    while (!signal?.aborted) {
      try {
        await runLiveSession(video, whepUrl, signal)
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return
      }
      if (signal?.aborted) return
      try {
        await sleep(1000, signal)
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return
      }
    }
  })()

  return {
    close: async () => {
      await run
    },
  }
}
