import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  type LibraryAsset,
  fetchLibraryAssetBlob,
  listLibraryAssets,
} from '../api/libraryAssets'
import { commitRouteTrajectory, previewRouteTrajectory } from '../api/trajectory'
import { formatBytes } from '../utils/formatBytes'
import { UiSegmentedControl } from './ui'
import './sourcePickerShared.css'
import './LibrarySourcePicker.css'

type SourceMode = 'local' | 'library'
type UploadPhase = 'checking' | 'saving' | 'refreshing'

const UPLOAD_PHASE_TEXT: Record<UploadPhase, string> = {
  checking: '正在检查碰撞风险…',
  saving: '正在保存到资源库…',
  refreshing: '正在刷新列表…',
}

const uploadErrorText = (code: string) => {
  const m: Record<string, string> = {
    expected_json: '请上传 .json 航线文件',
    invalid_route_schema: '航线 JSON 格式不正确（需包含 waypoints 数组且坐标为数字）',
    missing_scene_binding: '航线缺少 scene 绑定信息，请使用创建航线页重新导出',
    mission_scene_unavailable: '该场景未从无人机同步，无法绑定航线',
    invalid_kind: '类型无效',
    no_file: '未选择文件',
    upload_failed: '上传失败',
    trajectory_exe_missing: '轨迹优化工具不可用',
    trajectory_timeout: '轨迹优化超时',
    map_too_large: '场景范围过大，无法生成轨迹',
    corridor_failed: '无法生成安全走廊，请调整航点',
    optimization_failed: '轨迹优化失败，请调整航点',
    expected_route_json: '请上传 .route.json 航线文件',
    mission_scene_changed: '优化期间任务点云发生变化，请重试',
    route_asset_exists: '同名航线快照已存在',
  }
  return m[code] || code
}

export type LibrarySourcePickerProps = {
  label?: string
  disabled?: boolean
  value: File | null
  onChange: (file: File | null) => void
  /** inspect 侧栏样式 | modal 内表单样式 */
  layout?: 'inspect' | 'modal'
  showUploadButton?: boolean
  routeSceneKey?: string | null
  /** 仅允许从资源库选择（隐藏本机浏览） */
  libraryOnly?: boolean
  /** 室内巡检只看局部坐标航线；室外巡检只看 GPS 航线。缺省显示全部。 */
  routeTypeFilter?: 'gps' | 'local'
}

export const LibrarySourcePicker: React.FC<LibrarySourcePickerProps> = ({
  label,
  disabled = false,
  value,
  onChange,
  layout = 'inspect',
  showUploadButton = true,
  routeSceneKey = null,
  libraryOnly = false,
  routeTypeFilter,
}) => {
  const [mode, setMode] = useState<SourceMode>(libraryOnly ? 'library' : 'local')
  const [assets, setAssets] = useState<LibraryAsset[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadPhase, setUploadPhase] = useState<UploadPhase | null>(null)
  const [selectedLibraryId, setSelectedLibraryId] = useState('')
  const localInputRef = useRef<HTMLInputElement | null>(null)
  const uploadInputRef = useRef<HTMLInputElement | null>(null)

  const accept = '.json,application/json,.route.json'
  const visibleAssets = routeTypeFilter
    ? assets.filter((asset) => (asset.routeType === 'gps' ? 'gps' : 'local') === routeTypeFilter)
    : assets

  const loadList = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      const list = await listLibraryAssets({ sceneKey: routeSceneKey || undefined })
      setAssets(list)
    } catch (e) {
      setListError(e instanceof Error ? e.message : '列表加载失败')
      setAssets([])
    } finally {
      setListLoading(false)
    }
  }, [routeSceneKey])

  useEffect(() => {
    if (libraryOnly || mode === 'library') {
      void loadList()
    }
  }, [libraryOnly, mode, loadList])

  useEffect(() => {
    if (!value) {
      setSelectedLibraryId('')
    }
  }, [value])

  useEffect(() => {
    setSelectedLibraryId('')
  }, [routeSceneKey])

  const applyLibraryFile = async (id: string) => {
    if (!id) return
    setActionError(null)
    const meta = assets.find((a) => a.id === id)
    if (!meta) return
    try {
      const blob = await fetchLibraryAssetBlob(id)
      const file = new File([blob], meta.name, { type: 'application/json' })
      onChange(file)
      setSelectedLibraryId(id)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '拉取文件失败')
    }
  }

  const onLocalChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null
    setActionError(null)
    onChange(f)
    e.target.value = ''
  }

  const onUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setActionError(null)
    setUploading(true)
    setUploadPhase('checking')
    try {
      const preview = await previewRouteTrajectory(f)
      if (!preview.collisionFree) {
        const count = preview.summary?.collisionIntervalCount ?? preview.collisionIntervals.length
        throw new Error(`检测到 ${count} 处碰撞风险，请在画航线页修改航点`)
      }
      if (!window.confirm(`航线「${f.name}」未发现碰撞风险，是否确认保存到资源库？`)) {
        return
      }
      setUploadPhase('saving')
      await commitRouteTrajectory(preview.jobId)
      setUploadPhase('refreshing')
      await loadList()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'upload_failed'
      setActionError(uploadErrorText(msg))
    } finally {
      setUploading(false)
      setUploadPhase(null)
    }
  }

  const fieldClass = layout === 'inspect' ? 'inspect-field library-source-picker' : 'field library-source-picker'
  const labelClass = layout === 'inspect' ? 'inspect-label' : 'label'
  const inspectLibraryOnly = layout === 'inspect' && libraryOnly
  const librarySelectRow = (
    <div className="source-picker-row">
      <select
        className="source-picker-select"
        aria-label={label || '选择航线'}
        disabled={disabled || listLoading}
        value={selectedLibraryId}
        onChange={(e) => {
          const id = e.target.value
          setSelectedLibraryId(id)
          void applyLibraryFile(id)
        }}
      >
        <option value="">{listLoading ? '加载中…' : '选择已导入文件…'}</option>
        {visibleAssets.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({formatBytes(a.size)})
          </option>
        ))}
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
  const libraryMessages = (
    <>
      {listError && <p className="source-picker-msg error">{listError}</p>}
      {actionError && <p className="source-picker-msg error">{actionError}</p>}
      {value && (libraryOnly || mode === 'library') && selectedLibraryId && (
        <p className="source-picker-msg ok">已选：{value.name}</p>
      )}
    </>
  )

  return (
    <div className={fieldClass}>
      {label ? <span className={labelClass}>{label}</span> : null}
      {inspectLibraryOnly ? (
        <>
          {librarySelectRow}
          {libraryMessages}
        </>
      ) : (
        <div className="source-picker-body library-source-picker-body">
          {!libraryOnly && (
            <UiSegmentedControl
              className="library-source-mode"
              aria-label={label ? `${label}来源` : '文件来源'}
              value={mode}
              onChange={(next) => {
                setMode(next)
                setActionError(null)
              }}
              options={[
                { value: 'local', label: '本机', disabled },
                { value: 'library', label: '资源库', disabled },
              ]}
            />
          )}

          {!libraryOnly && mode === 'local' ? (
            <div className={`library-source-local ${value ? '' : 'is-empty'}`}>
              <button
                type="button"
                className="ui-control ui-control--secondary library-source-browse"
                disabled={disabled}
                onClick={() => localInputRef.current?.click()}
              >
                浏览…
              </button>
              <span className="library-source-name" title={value?.name}>
                {value ? value.name : '未选择文件'}
              </span>
              <input ref={localInputRef} type="file" accept={accept} className="library-source-hidden" onChange={onLocalChange} />
            </div>
          ) : (
            <div className="library-source-library">
              {librarySelectRow}
              {showUploadButton && (
                <div className="library-source-upload-row">
                  <button
                    type="button"
                    className="ui-control ui-control--secondary library-source-upload-btn"
                    disabled={disabled || uploading}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    上传到资源库…
                  </button>
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept={accept}
                    className="library-source-hidden"
                    onChange={(e) => void onUploadChange(e)}
                  />
                </div>
              )}
              {uploading && (
                <div className="library-source-upload-progress" role="status" aria-live="polite" aria-busy="true">
                  <div className="library-source-upload-progress-track" aria-hidden="true">
                    <span className="library-source-upload-progress-fill is-indeterminate" />
                  </div>
                  <span className="library-source-upload-progress-text">
                    {uploadPhase ? UPLOAD_PHASE_TEXT[uploadPhase] : '处理中…'}
                  </span>
                </div>
              )}
              {libraryMessages}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
