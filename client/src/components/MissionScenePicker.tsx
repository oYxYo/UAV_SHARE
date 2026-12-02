import React, { useCallback, useEffect, useState } from 'react'
import { fetchScenePcdFile, listScenes, type SceneRole, type SceneSummary } from '../api/scenes'
import { routePlanningCloud, SCENE_UI_TEXT } from '../scene/sceneRoleUi'
import { formatBytes } from '../utils/formatBytes'
import './sourcePickerShared.css'

export type MissionScenePickerProps = {
  label?: string
  /** Optional badge or hint rendered beside the visible label. */
  labelAddon?: React.ReactNode
  disabled?: boolean
  value: File | null
  onChange: (file: File | null) => void
  /** 选中场景时回调（供航线 sceneKey 过滤） */
  onSceneSelect?: (scene: SceneSummary | null) => void
  layout?: 'inspect' | 'modal'
  /** route：任务点云或优化点云，有优化结果时只加载优化点云。mission：仅任务点云。 */
  sceneUse?: 'mission' | 'route'
}

export const MissionScenePicker: React.FC<MissionScenePickerProps> = ({
  label,
  labelAddon,
  disabled = false,
  value,
  onChange,
  onSceneSelect,
  layout = 'inspect',
  sceneUse = 'mission',
}) => {
  const [scenes, setScenes] = useState<SceneSummary[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState('')

  const loadList = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      const role: SceneRole = sceneUse === 'route' ? 'route' : 'mission'
      const list = await listScenes(role)
      setScenes(sceneUse === 'route' ? list.filter((scene) => routePlanningCloud(scene).usable) : list)
    } catch (e) {
      setListError(e instanceof Error ? e.message : '列表加载失败')
      setScenes([])
    } finally {
      setListLoading(false)
    }
  }, [sceneUse])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    if (!value) {
      setSelectedKey('')
      onSceneSelect?.(null)
    }
  }, [value, onSceneSelect])

  const applyScene = async (sceneKey: string) => {
    if (!sceneKey) return
    setActionError(null)
    const meta = scenes.find((s) => s.sceneKey === sceneKey)
    if (!meta) return
    try {
      const file = await fetchScenePcdFile(meta, 'mission')
      onChange(file)
      onSceneSelect?.(meta)
      setSelectedKey(sceneKey)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '拉取点云失败')
    }
  }

  const fieldClass = layout === 'inspect' ? 'inspect-field mission-scene-picker' : 'field mission-scene-picker'
  const labelClass = layout === 'inspect' ? 'inspect-label' : 'label'
  const selectRow = (
    <div className="source-picker-row">
      <select
        className="source-picker-select"
        aria-label={label || '选择场景'}
        disabled={disabled || listLoading}
        value={selectedKey}
        onChange={(e) => {
          const key = e.target.value
          setSelectedKey(key)
          void applyScene(key)
        }}
      >
        <option value="">
          {listLoading
            ? '加载中…'
            : scenes.length === 0
              ? sceneUse === 'route'
                ? SCENE_UI_TEXT.emptyRouteSceneList
                : SCENE_UI_TEXT.emptyMissionList
              : sceneUse === 'route'
                ? SCENE_UI_TEXT.selectRouteScenePlaceholder
                : SCENE_UI_TEXT.selectMissionPlaceholder}
        </option>
        {scenes.map((s) => {
          const cloud = sceneUse === 'route' ? routePlanningCloud(s) : null
          const size = cloud ? cloud.pcdSize : s.mission.pcdSize
          const syncedAt = cloud?.refined ? null : s.mission.syncedAt
          return (
            <option key={s.sceneKey} value={s.sceneKey}>
              {s.displayName}
              {size != null ? ` (${formatBytes(size)})` : ''}
              {syncedAt ? ` · ${new Date(syncedAt).toLocaleString()}` : ''}
              {cloud?.refined ? ' · 优化' : ''}
            </option>
          )
        })}
      </select>
      <button
        type="button"
        className="ui-control ui-control--secondary source-picker-refresh"
        disabled={disabled || listLoading}
        onClick={() => void loadList()}
      >
        刷新
      </button>
    </div>
  )
  const messages = (
    <>
      {listError && <p className="source-picker-msg error">{listError}</p>}
      {actionError && <p className="source-picker-msg error">{actionError}</p>}
      {value && selectedKey && <p className="source-picker-msg ok">已选：{value.name}</p>}
    </>
  )

  return (
    <div className={fieldClass}>
      {label ? (
        <span className={labelClass}>
          {label}
          {labelAddon}
        </span>
      ) : null}
      {layout === 'inspect' ? (
        <>
          {selectRow}
          {messages}
        </>
      ) : (
        <div className="source-picker-body mission-scene-picker-body">
          {selectRow}
          {messages}
        </div>
      )}
    </div>
  )
}
