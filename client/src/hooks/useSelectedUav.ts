import { useEffect, useMemo } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import type { UavInfo } from '../pages/UavPage'
import { buildUavSearch, loadSelectedUav, saveSelectedUav } from '../storage/selectedUav'
import { normalizeSerialNumber } from '../uav/serialNumber'

function normalizeUav(partial: {
  serialNumber?: string
  id?: string
  ip: string
  port: string | number
  status?: string
}): UavInfo | null {
  const ip = String(partial.ip).trim()
  const port = String(partial.port).trim()
  const serialNumber = normalizeSerialNumber(partial.serialNumber)
  if (!serialNumber || !ip || !port) return null
  return {
    serialNumber,
    id: (partial.id && String(partial.id).trim()) || serialNumber,
    ip,
    port,
    ...(typeof partial.status === 'string' ? { status: partial.status } : {}),
  }
}

/**
 * 解析当前页选中的无人机。
 * 优先级：URL ?sn=&ip=&port= → location.state.uav → sessionStorage。
 * 若仅有 state/storage，会 replace 补齐查询参数，保证刷新后仍可恢复。
 */
export function useSelectedUav(options?: { storageFallback?: boolean }): UavInfo | null {
  const storageFallback = options?.storageFallback !== false
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const stateUav = (location.state as { uav?: UavInfo } | null)?.uav ?? undefined

  const uav = useMemo(() => {
    const snFromUrl = normalizeSerialNumber(searchParams.get('sn') || searchParams.get('serialNumber'))
    const ipFromUrl = (searchParams.get('ip') || '').trim()
    const portFromUrl = (searchParams.get('port') || '').trim()
    const stored = storageFallback ? loadSelectedUav() : null

    if (ipFromUrl && portFromUrl) {
      const sameState =
        stateUav &&
        stateUav.ip === ipFromUrl &&
        String(stateUav.port) === portFromUrl
          ? stateUav
          : null
      const sameStored =
        !sameState &&
        stored &&
        stored.ip === ipFromUrl &&
        String(stored.port) === portFromUrl
          ? stored
          : null
      const base = sameState || sameStored
      return normalizeUav({
        serialNumber: snFromUrl || base?.serialNumber,
        id: base?.id,
        ip: ipFromUrl,
        port: portFromUrl,
        status: base?.status,
      })
    }

    if (stateUav?.ip && stateUav.port != null && String(stateUav.port).trim()) {
      return normalizeUav(stateUav)
    }

    if (stored?.ip && stored.port != null && String(stored.port).trim()) {
      return normalizeUav(stored)
    }

    return null
  }, [searchParams, stateUav, storageFallback])

  useEffect(() => {
    if (!uav) return
    if (storageFallback) saveSelectedUav(uav)

    const curIp = (searchParams.get('ip') || '').trim()
    const curPort = (searchParams.get('port') || '').trim()
    const curSn = normalizeSerialNumber(searchParams.get('sn') || searchParams.get('serialNumber'))
    if (curIp === uav.ip && curPort === String(uav.port) && curSn === uav.serialNumber) return

    const prevState =
      location.state && typeof location.state === 'object' ? (location.state as Record<string, unknown>) : {}
    navigate(
      {
        pathname: location.pathname,
        search: `?${buildUavSearch(uav)}`,
        hash: location.hash,
      },
      { replace: true, state: { ...prevState, uav } },
    )
  }, [uav, searchParams, navigate, location.pathname, location.hash, location.state, storageFallback])

  return uav
}
