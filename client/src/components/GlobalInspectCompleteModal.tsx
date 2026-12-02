import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { UiModal } from './ui'
import { useWs } from '../ws/WsProvider'
import { uavHref, loadSelectedUav } from '../storage/selectedUav'
import { formatInspectSceneLabel } from '../inspect/inspectTaskDisplay'
import {
  asInspectCompletePromptStatus,
  inspectCompleteFailureShouldSkipPrompt,
  inspectCompleteStatusFromResultProcess,
  inspectCompleteTitle,
  isInspectCompletePromptSuppressed,
  type InspectCompletePrompt,
} from '../inspect/inspectCompletePrompt'
import './GlobalInspectCompleteModal.css'

function promptFromStatusPayload(data: {
  inspectTaskId?: string
  taskId?: string
  status?: unknown
  scene_name?: string | null
  route_name?: string | null
  ip?: string | null
  port?: string | null
  serialNumber?: string | null
  failure?: { code?: string | null; message?: string | null } | null
}): InspectCompletePrompt | null {
  const inspectTaskId = typeof data.inspectTaskId === 'string' ? data.inspectTaskId : data.taskId
  const status = asInspectCompletePromptStatus(data.status)
  if (!inspectTaskId || !status) return null
  if (status === 'failed' && inspectCompleteFailureShouldSkipPrompt(data.failure)) return null
  return {
    inspectTaskId,
    status,
    sceneName: data.scene_name,
    routeName: data.route_name,
    ip: data.ip,
    port: data.port != null ? String(data.port) : null,
    serialNumber: data.serialNumber,
  }
}

const GlobalInspectCompleteModal: React.FC = () => {
  const ws = useWs()
  const location = useLocation()
  const navigate = useNavigate()
  const [prompt, setPrompt] = useState<InspectCompletePrompt | null>(null)
  const offeredIdsRef = useRef<Set<string>>(new Set())

  const offerPrompt = useCallback((next: InspectCompletePrompt) => {
    if (offeredIdsRef.current.has(next.inspectTaskId)) return
    offeredIdsRef.current.add(next.inspectTaskId)
    setPrompt(next)
  }, [])

  useEffect(() => {
    const offAny = ws.subscribeAny((msg: { type?: string; data?: unknown }) => {
      if (!msg.data || typeof msg.data !== 'object') return
      const data = msg.data as Record<string, unknown>
      if (msg.type === 'inspect_task_status') {
        const next = promptFromStatusPayload({
          inspectTaskId: typeof data.inspectTaskId === 'string' ? data.inspectTaskId : undefined,
          taskId: typeof data.taskId === 'string' ? data.taskId : undefined,
          status: data.status,
          scene_name: typeof data.scene_name === 'string' ? data.scene_name : null,
          route_name: typeof data.route_name === 'string' ? data.route_name : null,
          ip: typeof data.ip === 'string' ? data.ip : null,
          port: data.port != null ? String(data.port) : null,
          serialNumber: typeof data.serialNumber === 'string' ? data.serialNumber : null,
          failure: (data.failure as { code?: string | null; message?: string | null } | null) ?? null,
        })
        if (next) offerPrompt(next)
        return
      }
      if (msg.type === 'inspect_result') {
        const status = inspectCompleteStatusFromResultProcess(data.process)
        const inspectTaskId = typeof data.taskId === 'string' ? data.taskId : undefined
        if (!inspectTaskId || !status) return
        offerPrompt({
          inspectTaskId,
          status,
          sceneName: typeof data.scene_name === 'string' ? data.scene_name : null,
          routeName: typeof data.route_name === 'string' ? data.route_name : null,
          ip: typeof data.ip === 'string' ? data.ip : null,
          port: data.port != null ? String(data.port) : null,
          serialNumber: typeof data.serialNumber === 'string' ? data.serialNumber : null,
        })
      }
    })
    return () => {
      offAny()
    }
  }, [ws, offerPrompt])

  const suppressed = isInspectCompletePromptSuppressed(location.pathname)
  const open = Boolean(prompt) && !suppressed

  const dismiss = () => setPrompt(null)

  const goToResults = () => {
    if (!prompt) return
    const stored = loadSelectedUav()
    const ip = prompt.ip || stored?.ip
    const port = prompt.port || (stored?.port != null ? String(stored.port) : '')
    const serialNumber = prompt.serialNumber || stored?.serialNumber || ''
    const sceneKey = formatInspectSceneLabel(prompt.sceneName)
    const state = {
      inspectTaskId: prompt.inspectTaskId,
      ...(sceneKey && sceneKey !== '—' ? { sceneKey } : {}),
    }
    setPrompt(null)
    if (ip && port) {
      navigate(uavHref('/inspection-data', { serialNumber, ip, port }), { state })
      return
    }
    navigate('/inspection-data', { state })
  }

  return (
    <UiModal
      open={open}
      backdropClassName="ui-v2 inspect-complete-modal-backdrop"
      panelClassName="inspect-complete-modal"
      role="dialog"
      ariaModal
      aria-labelledby="inspect-complete-title"
    >
      <h3 className="inspect-complete-modal-title" id="inspect-complete-title">
        {prompt ? inspectCompleteTitle(prompt.status) : '巡检任务已结束'}
      </h3>
      <p className="inspect-complete-modal-hint">
        {prompt?.sceneName
          ? `任务场景【${formatInspectSceneLabel(prompt.sceneName)}】已结束。是否前往对应的巡检结果页面？`
          : '是否前往对应的巡检结果页面？'}
      </p>
      <div className="inspect-complete-modal-actions">
        <button type="button" className="ui-control ui-control--secondary inspect-complete-modal-btn" onClick={dismiss}>
          留在此页
        </button>
        <button type="button" className="ui-control ui-control--primary inspect-complete-modal-btn" onClick={goToResults}>
          查看结果
        </button>
      </div>
    </UiModal>
  )
}

export default GlobalInspectCompleteModal
