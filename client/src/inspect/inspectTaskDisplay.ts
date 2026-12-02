export function formatInspectSceneLabel(sceneName?: string | null): string {
  const raw = String(sceneName || '').trim()
  if (!raw) return '—'
  return raw.replace(/\.pcd$/i, '') || raw
}

/** cmd_inspect / HTTP 巡检接口使用的 scene_name（不含 .pcd 后缀） */
export function inspectSceneNameForWire(sceneName?: string | null): string {
  const raw = String(sceneName || '').trim()
  if (!raw) return ''
  return raw.replace(/\.pcd$/i, '') || raw
}

/** 从资源库航线文件名提取可读航线名，例如 cube-1_new-route_2026-06-04_142339.route.json → new-route */
export function formatInspectRouteLabel(routeName?: string | null, sceneLabel?: string): string {
  const raw = String(routeName || '').trim()
  if (!raw) return '—'

  const base = raw.replace(/\.route\.json$/i, '')
  const withoutTs = base.replace(/_\d{4}-\d{2}-\d{2}_\d{6}$/, '')

  if (sceneLabel && sceneLabel !== '—') {
    const prefix = `${sceneLabel}_`
    if (withoutTs.startsWith(prefix)) return withoutTs.slice(prefix.length) || '—'
    const lowerPrefix = prefix.toLowerCase()
    if (withoutTs.toLowerCase().startsWith(lowerPrefix)) {
      return withoutTs.slice(prefix.length) || '—'
    }
  }

  const idx = withoutTs.indexOf('_')
  if (idx === -1) return withoutTs
  return withoutTs.slice(idx + 1) || '—'
}

export function formatInspectTaskTimeLabel(row: {
  resultTimestamp?: string | null
  createdAt?: string | null
  exec_time?: string | null
}): string {
  const raw = row.resultTimestamp ?? row.createdAt ?? row.exec_time
  if (!raw?.trim()) return '—'
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw.trim()
  return d.toISOString().slice(0, 19)
}

export function buildInspectTaskCardLines(row: {
  inspectTaskId: string
  scene_name?: string | null
  route_name?: string | null
  resultTimestamp?: string | null
  createdAt?: string | null
  exec_time?: string | null
}) {
  const sceneLabel = formatInspectSceneLabel(row.scene_name)
  const routeLabel = formatInspectRouteLabel(row.route_name, sceneLabel)
  return {
    pairLine: `${sceneLabel}  ${routeLabel}`,
    timeLine: formatInspectTaskTimeLabel(row),
    idLine: row.inspectTaskId,
  }
}
