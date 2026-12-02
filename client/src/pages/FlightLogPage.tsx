import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useWs } from '../ws/WsProvider'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import type { FlightLogEvent, FlightLogEventType } from '../types/flightLog'
import { listFlightLogEvents } from '../api/flightLog'
import { getLatestVideoStreamUrl } from '../api/uav'
import { getMappingIndex, type MappingIndexChunk } from '../api/mapping'
import {
  UiEmptyState,
  UiMetricCard,
  UiPageHeader,
  UiPanel,
  UiSegmentedControl,
  UiStatusBadge,
  UiTextAlert,
  UiToolbar,
  type UiStatusTone,
} from '../components/ui'
import { AppShell, AppShellBody, ScrollRegion } from '../components/layout'
import './FlightLogPage.css'

type TabKey = 'events' | 'files'

const formatTime = (t: string | undefined | null) => {
  if (!t) return '—'
  try {
    return new Date(t).toLocaleString()
  } catch {
    return t
  }
}

const typeLabel: Record<FlightLogEventType, string> = {
  cmd_sent: '指令下发',
  inspect_result: '任务结果',
  mapping_result: '建图结果',
  uav_state_change: '状态变化',
  uav_alert: '无人机告警',
}

const processTone = (processRaw: unknown): UiStatusTone => {
  const process = String(processRaw ?? '')
    .trim()
    .toLowerCase()
  if (['success', 'succeeded', 'completed', 'done'].includes(process)) return 'success'
  if (['failed', 'error', 'fail'].includes(process)) return 'danger'
  if (['cancelled', 'canceled', 'interrupted', 'timeout'].includes(process)) return 'warning'
  if (process) return 'running'
  return 'neutral'
}

/** Map real flight-log event types / payloads to shared status tones. */
const resolveEventBadge = (e: FlightLogEvent): { tone: UiStatusTone; label: string } => {
  const label = typeLabel[e.type]

  if (e.type === 'uav_alert') {
    const level = String(e.payload?.level ?? e.level ?? '')
      .trim()
      .toLowerCase()
    if (level === 'error' || level === 'danger' || level === 'critical') {
      return { tone: 'danger', label }
    }
    if (level === 'warn' || level === 'warning') {
      return { tone: 'warning', label }
    }
    return { tone: 'warning', label }
  }

  if (e.type === 'cmd_sent') {
    return { tone: 'running', label }
  }

  if (e.type === 'inspect_result' || e.type === 'mapping_result') {
    return { tone: processTone(e.payload?.process), label }
  }

  if (e.type === 'uav_state_change') {
    return { tone: 'neutral', label }
  }

  if (e.level === 'error') return { tone: 'danger', label }
  if (e.level === 'warn') return { tone: 'warning', label }
  return { tone: 'neutral', label }
}

const buildEventKv = (e: FlightLogEvent): Array<[string, string]> => {
  const kv: Array<[string, string]> = []
  const p = e.payload as Record<string, unknown> | undefined
  if (e.type === 'cmd_sent' && p) {
    kv.push(['cmd', String(p.cmdType ?? '—')])
    if (typeof p.params === 'object' && p.params) {
      for (const [k, v] of Object.entries(p.params as Record<string, unknown>).slice(0, 4)) {
        kv.push([k, String(v)])
      }
    }
  } else if (e.type === 'inspect_result' && p) {
    kv.push(['process', String(p.process ?? '—')])
    kv.push(['inspectTaskId', String(p.inspectTaskId ?? '—')])
  } else if (e.type === 'mapping_result' && p) {
    kv.push(['process', String(p.process ?? '—')])
    kv.push(['mappingTaskId', String(p.mappingTaskId ?? '—')])
  } else if (e.type === 'uav_state_change' && p) {
    const next = (p.next ?? {}) as Record<string, unknown>
    kv.push(['mission_state', String(next.mission_state ?? '—')])
    kv.push(['loc_mode', String(next.loc_mode ?? '—')])
    kv.push(['flight_mode', String(next.flight_mode ?? '—')])
    kv.push(['in_mapping', String(next.in_mapping ?? '—')])
  } else if (e.type === 'uav_alert' && p) {
    kv.push(['level', String(p.level ?? '—')])
    kv.push(['code', String(p.code ?? '—')])
    kv.push(['message', String(p.message ?? '—')])
    kv.push(['active', String(p.active ?? '—')])
  }
  return kv
}

const FlightLogPage: React.FC = () => {
  const navigate = useNavigate()
  const ws = useWs()

  const uav = useSelectedUav()
  const uavIp = uav?.ip
  const uavPort = uav ? String(uav.port) : null

  const [events, setEvents] = useState<FlightLogEvent[]>([])
  const [loading, setLoading] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const eventTypeOptions = useMemo<FlightLogEventType[]>(
    () => ['cmd_sent', 'inspect_result', 'mapping_result', 'uav_state_change', 'uav_alert'],
    [],
  )
  const [selectedTypes, setSelectedTypes] = useState<FlightLogEventType[]>(eventTypeOptions)

  const [selectedTaskId, setSelectedTaskId] = useState<string>('all')
  const [tab, setTab] = useState<TabKey>('events')

  const loadedTaskIdsRef = useRef<Set<string>>(new Set())

  const tasks = useMemo(() => {
    const set = new Set<string>()
    for (const e of events) {
      const tid = e.taskId
      if (typeof tid === 'string' && tid) set.add(tid)
    }
    return Array.from(set).slice(0, 50)
  }, [events])

  const visibleEvents = useMemo(() => {
    const typeSet = new Set(selectedTypes)
    return events.filter((e) => {
      if (!typeSet.has(e.type)) return false
      if (selectedTaskId !== 'all') {
        if (!e.taskId || e.taskId !== selectedTaskId) return false
      }
      return true
    })
  }, [events, selectedTaskId, selectedTypes])

  const mappingTaskId = useMemo(() => {
    for (const e of events) {
      if (e.type !== 'cmd_sent') continue
      const tid = e.taskId
      if (!tid?.startsWith('TASK_MAPPING_')) continue
      const cmdType = e.payload?.cmdType as string | undefined
      if (cmdType === 'cmd_mapping') return tid
    }
    return null
  }, [events])

  const [mappingIndex, setMappingIndex] = useState<MappingIndexChunk[] | null>(null)
  const [mappingIndexErr, setMappingIndexErr] = useState<string | null>(null)
  const [videoWsUrl, setVideoWsUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!uavIp || !uavPort) return

    const ac = new AbortController()
    setLoading(true)
    setErrorText(null)
    setEvents([])
    loadedTaskIdsRef.current = new Set()

    void listFlightLogEvents({ ip: uavIp, port: uavPort }, { limit: 200, types: selectedTypes, signal: ac.signal })
      .then((rows) => {
        setEvents(rows)
        for (const e of rows) {
          if (e.taskId) loadedTaskIdsRef.current.add(e.taskId)
        }
      })
      .catch((e) => {
        if (ac.signal.aborted) return
        setErrorText(e instanceof Error ? e.message : 'load_failed')
      })
      .finally(() => setLoading(false))

    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uavIp, uavPort, selectedTypes])

  useEffect(() => {
    if (!uavIp || !uavPort) return

    const off = ws.subscribe('flight_log_event', (msg) => {
      const ev = msg.data as FlightLogEvent | undefined
      if (!ev) return
      if (ev.uavKey !== `${uavIp}:${uavPort}`) return
      if (!selectedTypes.includes(ev.type)) return

      setEvents((prev) => {
        if (prev.some((x) => x.id === ev.id)) return prev
        const next = [ev, ...prev]
        next.sort((a, b) => {
          const ta = Date.parse(a.ts || '') || 0
          const tb = Date.parse(b.ts || '') || 0
          return tb - ta
        })
        return next.slice(0, 500)
      })
    })

    return () => off()
  }, [ws, uavIp, uavPort, selectedTypes])

  useEffect(() => {
    if (!uavIp || !uavPort) return
    if (tab !== 'files') return

    const ac = new AbortController()

    setMappingIndex(null)
    setMappingIndexErr(null)

    if (mappingTaskId?.startsWith('TASK_MAPPING_')) {
      void getMappingIndex(mappingTaskId, { signal: ac.signal })
        .then((r) => setMappingIndex(r.chunks))
        .catch((e) => {
          if (ac.signal.aborted) return
          setMappingIndexErr(e instanceof Error ? e.message : 'load_failed')
        })
    }

    void getLatestVideoStreamUrl({ ip: uavIp, port: String(uavPort) }, { signal: ac.signal })
      .then((url) => setVideoWsUrl(url))
      .catch(() => {})

    return () => ac.abort()
  }, [tab, uavIp, uavPort, mappingTaskId])

  const backButton = (
    <button
      type="button"
      className="ui-control ui-control--secondary flight-log-back-btn"
      onClick={() => {
        if (uav) navigate(uavHref('/uav', uav), { state: { uav } })
        else navigate('/')
      }}
    >
      返回 UAV 页面
    </button>
  )

  if (!uav || !uavIp || !uavPort) {
    return (
      <AppShell className="ui-v2 flight-log-page app-shell--scrollable-sm">
        <UiPageHeader
          title="飞行日志"
          description="查看指令、任务结果与无人机状态事件"
          actions={
            <button
              type="button"
              className="ui-control ui-control--secondary flight-log-back-btn"
              onClick={() => navigate('/')}
            >
              返回首页
            </button>
          }
        />
        <UiEmptyState
          centered
          title="未选择无人机"
          description="请从首页或 UAV 页面进入本页，以便加载对应飞行日志。"
        />
      </AppShell>
    )
  }

  const filterSummary =
    selectedTaskId === 'all'
      ? `类型 ${selectedTypes.length}/${eventTypeOptions.length}`
      : `任务筛选 · 类型 ${selectedTypes.length}/${eventTypeOptions.length}`

  return (
    <AppShell className="ui-v2 flight-log-page app-shell--scrollable-sm">
      <UiPageHeader
        className="flight-log-header"
        title="飞行日志"
        description={`${uav.id} · ${uav.ip}:${uav.port}`}
        actions={backButton}
      >
        <UiSegmentedControl
          aria-label="飞行日志视图"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'events', label: '事件' },
            { value: 'files', label: '文件' },
          ]}
        />
      </UiPageHeader>

      <AppShellBody>
        <main className="flight-log-main">
          <div className="ui-metric-row flight-log-metrics">
            <UiMetricCard label="已加载事件" value={loading ? '…' : events.length} hint="最多保留 500 条实时合并" />
            <UiMetricCard label="当前可见" value={loading ? '…' : visibleEvents.length} hint={filterSummary} />
            <UiMetricCard
              label="任务数"
              value={tasks.length}
              hint={selectedTaskId === 'all' ? '未按任务过滤' : selectedTaskId}
            />
          </div>

          {tab === 'events' && (
            <UiToolbar className="flight-log-toolbar" aria-label="事件筛选">
              <div className="flight-log-toolbar-group">
                <label className="flight-log-field" htmlFor="flight-log-task-filter">
                  <span className="flight-log-field-label">任务</span>
                  <select
                    id="flight-log-task-filter"
                    value={selectedTaskId}
                    onChange={(e) => setSelectedTaskId(e.target.value)}
                    className="flight-log-filter-select"
                  >
                    <option value="all">全部</option>
                    {tasks.map((tid) => (
                      <option key={tid} value={tid}>
                        {tid}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flight-log-toolbar-group types">
                <span className="flight-log-field-label" id="flight-log-type-filter-label">
                  类型
                </span>
                <div className="flight-log-type-chips" role="group" aria-labelledby="flight-log-type-filter-label">
                  {eventTypeOptions.map((t) => {
                    const active = selectedTypes.includes(t)
                    return (
                      <label key={t} className={`flight-log-type-chip${active ? ' is-active' : ''}`}>
                        <input
                          type="checkbox"
                          checked={active}
                          onChange={(e) => {
                            const checked = e.target.checked
                            setSelectedTypes((prev) => {
                              if (checked) return prev.includes(t) ? prev : [...prev, t]
                              return prev.filter((x) => x !== t)
                            })
                          }}
                        />
                        <span>{typeLabel[t]}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            </UiToolbar>
          )}

          <ScrollRegion className="flight-log-content">
            <UiTextAlert open={!!errorText} className="flight-log-error">
              日志加载失败：{errorText}
            </UiTextAlert>

            {tab === 'events' && (
              <>
                {loading && (
                  <UiEmptyState title="正在加载日志…" description="正在读取该无人机的飞行事件历史。" />
                )}
                {!loading && visibleEvents.length === 0 && (
                  <UiEmptyState
                    title={events.length === 0 ? '暂无事件' : '筛选结果为空'}
                    description={
                      events.length === 0
                        ? '该无人机还没有可展示的飞行日志。可稍后刷新，或切换到「文件」查看视频流与点云索引。'
                        : '当前任务或类型筛选没有匹配事件。请调整筛选条件。'
                    }
                  />
                )}
                {!loading && visibleEvents.length > 0 && (
                  <div className="flight-log-table-wrap">
                    <table className="flight-log-table">
                      <thead>
                        <tr>
                          <th scope="col">类型</th>
                          <th scope="col">时间</th>
                          <th scope="col">任务</th>
                          <th scope="col">详情</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleEvents.map((e) => {
                          const badge = resolveEventBadge(e)
                          const kv = buildEventKv(e)
                          return (
                            <tr key={e.id}>
                              <td data-label="类型">
                                <UiStatusBadge tone={badge.tone} title={e.type}>
                                  {badge.label}
                                </UiStatusBadge>
                              </td>
                              <td data-label="时间" className="flight-log-mono flight-log-time">
                                {formatTime(e.ts)}
                              </td>
                              <td data-label="任务" className="flight-log-mono flight-log-task">
                                {e.taskId || '—'}
                              </td>
                              <td data-label="详情">
                                {kv.length > 0 ? (
                                  <div className="flight-log-kv-grid">
                                    {kv.map(([k, v]) => (
                                      <div key={k} className="flight-log-kv">
                                        <span className="flight-log-kv-key">{k}</span>
                                        <span className={k.toLowerCase().includes('id') || k === 'cmd' ? 'flight-log-mono' : undefined}>
                                          {v}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="flight-log-muted">—</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}

            {tab === 'files' && (
              <section className="flight-log-files">
                <UiPanel title="视频流">
                  {videoWsUrl ? (
                    <p className="flight-log-mono flight-log-file-value">{videoWsUrl}</p>
                  ) : (
                    <UiEmptyState title="暂无视频流" description="当前未取到最新视频流地址。" />
                  )}
                </UiPanel>

                <UiPanel title={mappingTaskId ? `点云索引 · ${mappingTaskId}` : '点云索引'}>
                  {!mappingTaskId ? (
                    <UiEmptyState
                      title="暂无映射任务"
                      description="事件中尚未出现 cmd_mapping 任务，点云索引会在建图任务出现后加载。"
                    />
                  ) : mappingIndexErr ? (
                    <UiEmptyState title="点云索引加载失败" description={mappingIndexErr} />
                  ) : mappingIndex ? (
                    <div className="flight-log-file-value">
                      <p className="flight-log-muted">chunk 数：{mappingIndex.length}</p>
                      {mappingIndex.length > 0 && (
                        <div className="flight-log-file-chunks">
                          {mappingIndex.slice(0, 20).map((c, idx) => (
                            <div key={`${c.chunkIndex}-${idx}`} className="flight-log-file-chunk-row">
                              <span className="flight-log-mono">#{c.chunkIndex}</span>
                              <span className="flight-log-mono">{c.fileName}</span>
                              {c.timestamp && (
                                <span className="flight-log-time">{formatTime(c.timestamp)}</span>
                              )}
                            </div>
                          ))}
                          {mappingIndex.length > 20 && (
                            <p className="flight-log-muted">仅展示前 20 条</p>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <UiEmptyState title="正在加载点云索引…" description="读取映射任务 chunk 列表。" />
                  )}
                </UiPanel>
              </section>
            )}
          </ScrollRegion>
        </main>
      </AppShellBody>
    </AppShell>
  )
}

export default FlightLogPage
