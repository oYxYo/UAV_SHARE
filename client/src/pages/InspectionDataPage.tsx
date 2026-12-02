import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { createSceneOrbitControls, detachOrbitControlsPointerGuards } from '../three/orbitControlsSetup'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  getInspectTaskPcdArrayBuffer,
  getInspectTaskPhotoUrl,
  getInspectTaskVideoUrl,
  listInspectTaskAlbum,
  listInspectTasks,
  type InspectAlbumPhoto,
  type InspectTaskRow,
} from '../api/inspect'
import {
  deleteInspectArchive,
  listInspectArchives,
  type InspectArchiveRow,
} from '../api/scenes'
import {
  getLocalImageUrl,
  getLocalPcdArrayBuffer,
  getLocalVideoUrl,
  listLocalStorageEntries,
  type LocalStorageEntry,
} from '../api/localStorage'
import { useSelectedUav } from '../hooks/useSelectedUav'
import { uavHref } from '../storage/selectedUav'
import {
  UiEmptyState,
  UiMetricCard,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiSegmentedControl,
  UiStatusBadge,
  UiTextAlert,
  type UiStatusTone,
} from '../components/ui'
import { RecordedCameraVideo } from '../components/ui/RecordedCameraVideo'
import { AppShell, SidePanelPane, SplitWorkbench } from '../components/layout'
import { usePcdBinaryDecoder } from '../hooks/usePcdBinaryDecoder'
import { clearGroupChildren } from '../three/dispose'
import { fitCameraToSceneContent } from '../three/cameraFit'
import { buildInspectTaskCardLines } from '../inspect/inspectTaskDisplay'
import { resolveInspectionDeepLink } from '../inspect/inspectCompletePrompt'
import './InspectionDataPage.css'

type SourceTab = 'archive' | 'local' | 'uav'

type InspectionDataNavState = {
  sceneKey?: string
  inspectTaskId?: string
}

type TaskRow = {
  key: string
  inspectTaskId: string
  pairLine: string
  timeLine: string
  idLine: string
  status?: string
  createdAtTs: number
  sceneName?: string
  routeName?: string
  sceneKey?: string
  hasPcd?: boolean
  hasVideo?: boolean
  hasInfraredVideo?: boolean
}

const toCreatedAtTs = (row: InspectTaskRow): number => {
  const raw = row.resultTimestamp ?? row.createdAt ?? row.exec_time
  const ts = raw ? Date.parse(raw) : NaN
  return Number.isFinite(ts) ? ts : 0
}

const isWindowsDriveRootPath = (value: string | null) => /^[a-zA-Z]:\\?$/.test(value ?? '')
const isPcdFile = (value: string) => value.toLowerCase().endsWith('.pcd')
const isMp4File = (value: string) => value.toLowerCase().endsWith('.mp4')
const isPngFile = (value: string) => value.toLowerCase().endsWith('.png')

type ActivePhoto = { id: string; name: string }
const PHOTO_ZOOM_MIN = 0.5
const PHOTO_ZOOM_MAX = 5
const PHOTO_ZOOM_STEP = 0.25

const clampPhotoZoom = (value: number) =>
  Math.min(PHOTO_ZOOM_MAX, Math.max(PHOTO_ZOOM_MIN, Math.round(value * 100) / 100))

const resolveInspectStatus = (status?: string): { tone: UiStatusTone; label: string } | null => {
  const raw = String(status || '')
    .trim()
    .toLowerCase()
  if (!raw) return null
  if (['succeeded', 'success', 'completed', 'done'].includes(raw)) {
    return { tone: 'success', label: '完成' }
  }
  if (['failed', 'error'].includes(raw)) {
    return { tone: 'danger', label: '失败' }
  }
  if (['cancelled', 'canceled', 'interrupted', 'ending'].includes(raw)) {
    return { tone: 'warning', label: '中断' }
  }
  if (['active', 'running', 'sent', 'acknowledged', 'connecting', 'pending'].includes(raw)) {
    return { tone: 'running', label: '执行中' }
  }
  if (raw === 'offline') {
    return { tone: 'offline', label: '离线' }
  }
  return { tone: 'neutral', label: String(status).trim() }
}

const InspectionDataPage: React.FC = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const uav = useSelectedUav({ storageFallback: false })
  const navState = (location.state as InspectionDataNavState | null) ?? null
  const filterSceneKey = (navState?.sceneKey || '').trim() || null
  const navInspectTaskId = (navState?.inspectTaskId || '').trim() || null
  const [sourceTab, setSourceTab] = useState<SourceTab>(uav ? 'uav' : 'archive')
  const [loadingTasks, setLoadingTasks] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [uavTasks, setUavTasks] = useState<TaskRow[]>([])
  const [archiveTasks, setArchiveTasks] = useState<TaskRow[]>([])
  const [archiveReloadToken, setArchiveReloadToken] = useState(0)
  const [selectedArchiveSceneKey, setSelectedArchiveSceneKey] = useState<string>(
    () => (navState?.sceneKey || '').trim(),
  )
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null)
  const [archiveSelectMode, setArchiveSelectMode] = useState(false)
  const [checkedArchiveKeys, setCheckedArchiveKeys] = useState<string[]>([])
  const [deletingArchives, setDeletingArchives] = useState(false)
  const [archiveActionError, setArchiveActionError] = useState<string | null>(null)
  const [localPath, setLocalPath] = useState<string | null>(null)
  const [localParentPath, setLocalParentPath] = useState<string | null>(null)
  const [localEntries, setLocalEntries] = useState<LocalStorageEntry[]>([])
  const [localLoading, setLocalLoading] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [localReloadToken, setLocalReloadToken] = useState(0)
  const [selectedLocalPcdPath, setSelectedLocalPcdPath] = useState<string | null>(null)
  const [selectedLocalPcdName, setSelectedLocalPcdName] = useState<string | null>(null)
  const [localPcdLoadToken, setLocalPcdLoadToken] = useState(0)
  const [selectedLocalVideoPath, setSelectedLocalVideoPath] = useState<string | null>(null)
  const [selectedLocalVideoName, setSelectedLocalVideoName] = useState<string | null>(null)
  const [localVideoLoadToken, setLocalVideoLoadToken] = useState(0)
  const [inspectPcdMissing, setInspectPcdMissing] = useState(false)
  const [archivedVideoMissing, setArchivedVideoMissing] = useState(false)
  const [archivedInfraredMissing, setArchivedInfraredMissing] = useState(false)
  const [archivedVideoReady, setArchivedVideoReady] = useState(false)
  const [archivedVideoReadyTaskKey, setArchivedVideoReadyTaskKey] = useState('')
  const [archivedVideoLoadToken, setArchivedVideoLoadToken] = useState(0)
  const [albumPhotos, setAlbumPhotos] = useState<InspectAlbumPhoto[]>([])
  const [albumLoading, setAlbumLoading] = useState(false)
  const [albumError, setAlbumError] = useState<string | null>(null)
  const [selectedPhotoName, setSelectedPhotoName] = useState<string | null>(null)
  const [photoZoom, setPhotoZoom] = useState(1)
  const [photoOffset, setPhotoOffset] = useState({ x: 0, y: 0 })
  const [photoDragging, setPhotoDragging] = useState(false)
  const photoDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)
  const photoStageRef = useRef<HTMLDivElement | null>(null)
  const photoZoomRef = useRef(1)
  const [pointcloudLoading, setPointcloudLoading] = useState(false)
  const [pointcloudError, setPointcloudError] = useState<string | null>(null)
  const [pointcloudRenderLoading, setPointcloudRenderLoading] = useState(false)
  const [pointcloudRenderError, setPointcloudRenderError] = useState<string | null>(null)
  const [pointcloudLoadedCount, setPointcloudLoadedCount] = useState(0)
  const pointcloudContainerRef = useRef<HTMLDivElement | null>(null)
  const pointcloudSceneRef = useRef<THREE.Scene | null>(null)
  const pointcloudCameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const pointcloudControlsRef = useRef<OrbitControls | null>(null)
  const pointcloudRendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const pointcloudGroupRef = useRef<THREE.Group | null>(null)
  const pointcloudRafRef = useRef(0)
  const loadSeqRef = useRef(0)
  const pcdDecoderRef = usePcdBinaryDecoder()

  const exitArchiveSelectMode = () => {
    setArchiveSelectMode(false)
    setCheckedArchiveKeys([])
  }

  useEffect(() => {
    if (!uav) {
      setUavTasks([])
      return
    }
    const ac = new AbortController()

    setLoadingTasks(true)
    setLoadError(null)

    void listInspectTasks({ ip: uav.ip, port: String(uav.port) }, { signal: ac.signal })
      .then((rows) => {
        const sortedServerRows = [...rows].sort((a, b) => toCreatedAtTs(b) - toCreatedAtTs(a))
        const nextUavTasks: TaskRow[] = sortedServerRows.map((row) => {
          const ts = toCreatedAtTs(row)
          const card = buildInspectTaskCardLines(row)
          return {
            key: `uav:${row.inspectTaskId}`,
            inspectTaskId: row.inspectTaskId,
            pairLine: card.pairLine,
            timeLine: card.timeLine,
            idLine: card.idLine,
            status: row.status,
            createdAtTs: ts,
            sceneName: row.scene_name,
            routeName: row.route_name,
          }
        })

        setUavTasks(nextUavTasks)
      })
      .catch((err) => {
        if (ac.signal.aborted) return
        setLoadError(err instanceof Error ? err.message : 'load_failed')
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoadingTasks(false)
      })

    return () => ac.abort()
  }, [uav])

  useEffect(() => {
    const ac = new AbortController()
    setLoadError(null)
    setLoadingTasks(true)
    void listInspectArchives({ signal: ac.signal })
      .then((rows: InspectArchiveRow[]) => {
        if (ac.signal.aborted) return
        const next: TaskRow[] = rows.map((row) => {
          const ts = row.createdAt ? Date.parse(row.createdAt) : 0
          const card = buildInspectTaskCardLines({
            inspectTaskId: row.inspectTaskId,
            scene_name: row.scene_name || row.displayName,
            route_name: row.route_name,
            createdAt: row.createdAt,
          })
          return {
            key: `archive:${row.sceneKey}:${row.inspectTaskId}`,
            inspectTaskId: row.inspectTaskId,
            pairLine: card.pairLine,
            timeLine: card.timeLine,
            idLine: card.idLine,
            status: row.status || undefined,
            createdAtTs: Number.isFinite(ts) ? ts : 0,
            sceneName: row.scene_name || row.displayName || row.sceneKey,
            routeName: row.route_name || undefined,
            sceneKey: row.sceneKey,
            hasPcd: row.hasPcd,
            hasVideo: row.hasVideo,
            hasInfraredVideo: row.hasInfraredVideo,
          }
        })
        setArchiveTasks(next)
      })
      .catch((err) => {
        if (ac.signal.aborted) return
        setLoadError(err instanceof Error ? err.message : 'list_inspect_archives_failed')
        setArchiveTasks([])
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoadingTasks(false)
      })
    return () => ac.abort()
  }, [archiveReloadToken])

  const archiveSceneKeys = useMemo(() => {
    const set = new Set<string>()
    for (const t of archiveTasks) {
      if (t.sceneKey) set.add(t.sceneKey)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [archiveTasks])

  useEffect(() => {
    if (archiveSceneKeys.length === 0) {
      if (selectedArchiveSceneKey) setSelectedArchiveSceneKey('')
      if (archiveSelectMode) exitArchiveSelectMode()
      return
    }
    if (selectedArchiveSceneKey && archiveSceneKeys.includes(selectedArchiveSceneKey)) return
    const preferred = filterSceneKey && archiveSceneKeys.includes(filterSceneKey) ? filterSceneKey : archiveSceneKeys[0]
    setSelectedArchiveSceneKey(preferred)
    if (archiveSelectMode) exitArchiveSelectMode()
  }, [archiveSceneKeys, selectedArchiveSceneKey, filterSceneKey, archiveSelectMode])

  useEffect(() => {
    if (sourceTab !== 'archive' && archiveSelectMode) exitArchiveSelectMode()
  }, [sourceTab, archiveSelectMode])

  const sceneArchiveTasks = useMemo(() => {
    if (!selectedArchiveSceneKey) return []
    return archiveTasks.filter((t) => t.sceneKey === selectedArchiveSceneKey)
  }, [archiveTasks, selectedArchiveSceneKey])

  const activeTasks = sourceTab === 'archive' ? sceneArchiveTasks : sourceTab === 'uav' ? uavTasks : []

  useEffect(() => {
    setCheckedArchiveKeys((prev) => prev.filter((key) => sceneArchiveTasks.some((t) => t.key === key)))
  }, [sceneArchiveTasks])

  useEffect(() => {
    if (sourceTab === 'local') return
    if (activeTasks.length === 0) {
      setSelectedTaskKey(null)
      return
    }
    if (selectedTaskKey && activeTasks.some((t) => t.key === selectedTaskKey)) return
    setSelectedTaskKey(activeTasks[0].key)
  }, [activeTasks, selectedTaskKey, sourceTab])

  const selectedTask = useMemo(
    () => activeTasks.find((x) => x.key === selectedTaskKey) ?? null,
    [activeTasks, selectedTaskKey],
  )

  useEffect(() => {
    const resolved = resolveInspectionDeepLink({
      inspectTaskId: navInspectTaskId,
      uavTasks,
      archiveTasks,
      hasUav: Boolean(uav),
    })
    if (!resolved) return
    setSourceTab(resolved.sourceTab)
    if (resolved.sceneKey) setSelectedArchiveSceneKey(resolved.sceneKey)
    setSelectedTaskKey(resolved.taskKey)
  }, [navInspectTaskId, uavTasks, archiveTasks, uav])

  const allSceneTasksChecked =
    sceneArchiveTasks.length > 0 && sceneArchiveTasks.every((t) => checkedArchiveKeys.includes(t.key))

  const toggleArchiveChecked = (key: string) => {
    setCheckedArchiveKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  const toggleCheckAllSceneArchives = () => {
    if (allSceneTasksChecked) {
      setCheckedArchiveKeys([])
      return
    }
    setCheckedArchiveKeys(sceneArchiveTasks.map((t) => t.key))
  }

  const handleDeleteCheckedArchives = async () => {
    const targets = sceneArchiveTasks.filter((t) => checkedArchiveKeys.includes(t.key))
    if (targets.length === 0) return
    const sceneLabel = selectedArchiveSceneKey || '当前场景'
    if (!window.confirm(`确定删除场景「${sceneLabel}」下已选的 ${targets.length} 条巡检归档？`)) return
    setArchiveActionError(null)
    setDeletingArchives(true)
    try {
      for (const task of targets) {
        if (!task.sceneKey || !task.inspectTaskId) continue
        await deleteInspectArchive(task.sceneKey, task.inspectTaskId)
      }
      exitArchiveSelectMode()
      setArchiveReloadToken((n) => n + 1)
    } catch (e) {
      setArchiveActionError(e instanceof Error ? e.message : '删除失败')
      setArchiveReloadToken((n) => n + 1)
    } finally {
      setDeletingArchives(false)
    }
  }

  useEffect(() => {
    if (sourceTab !== 'local') return
    const ac = new AbortController()
    setLocalLoading(true)
    setLocalError(null)
    void listLocalStorageEntries({ dir: localPath, signal: ac.signal })
      .then((result) => {
        if (ac.signal.aborted) return
        setLocalPath(result.currentPath)
        setLocalParentPath(result.parentPath)
        setLocalEntries(result.entries)
      })
      .catch((err) => {
        if (ac.signal.aborted) return
        setLocalError(err instanceof Error ? err.message : 'load_local_storage_failed')
        setLocalEntries([])
      })
      .finally(() => {
        if (!ac.signal.aborted) setLocalLoading(false)
      })
    return () => ac.abort()
  }, [sourceTab, localPath, localReloadToken])

  const currentLocalPathText = localPath || '磁盘根目录'
  const localFolderCount = localEntries.filter((entry) => entry.isDirectory).length
  const localFileCount = localEntries.length - localFolderCount
  const canGoUpInLocalExplorer = !!localParentPath || isWindowsDriveRootPath(localPath)
  const localVideoUrl = useMemo(
    () => (selectedLocalVideoPath ? getLocalVideoUrl(selectedLocalVideoPath) : ''),
    [selectedLocalVideoPath],
  )

  const activePhotos = useMemo((): ActivePhoto[] => {
    if (sourceTab === 'local') {
      return localEntries
        .filter((entry) => !entry.isDirectory && isPngFile(entry.name))
        .map((entry) => ({ id: entry.fullPath, name: entry.name }))
    }
    if (sourceTab === 'uav' || sourceTab === 'archive') {
      return albumPhotos.map((photo) => ({ id: photo.name, name: photo.name }))
    }
    return []
  }, [sourceTab, localEntries, albumPhotos])

  const selectedPhotoLabel = useMemo(() => {
    if (!selectedPhotoName) return ''
    const found = activePhotos.find((photo) => photo.id === selectedPhotoName)
    if (found) return found.name
    const parts = selectedPhotoName.split(/[/\\]/)
    return parts[parts.length - 1] || selectedPhotoName
  }, [selectedPhotoName, activePhotos])

  const archivedVideoUrl = useMemo(() => {
    if ((sourceTab !== 'uav' && sourceTab !== 'archive') || !selectedTask?.inspectTaskId) return ''
    return getInspectTaskVideoUrl(selectedTask.inspectTaskId, { scene_name: selectedTask.sceneName, camera: 'visible' })
  }, [sourceTab, selectedTask?.inspectTaskId, selectedTask?.sceneName])

  const archivedInfraredVideoUrl = useMemo(() => {
    if ((sourceTab !== 'uav' && sourceTab !== 'archive') || !selectedTask?.inspectTaskId) return ''
    return getInspectTaskVideoUrl(selectedTask.inspectTaskId, {
      scene_name: selectedTask.sceneName,
      camera: 'infrared',
    })
  }, [sourceTab, selectedTask?.inspectTaskId, selectedTask?.sceneName])

  const archivedVideoTaskKey = selectedTask
    ? `${selectedTask.inspectTaskId}:${selectedTask.sceneName ?? ''}`
    : ''

  const visibleKnownMissing = selectedTask?.hasVideo === false || archivedVideoMissing
  const infraredKnownMissing = selectedTask?.hasInfraredVideo === false || archivedInfraredMissing
  const archivedVideoUnavailable = !selectedTask || (visibleKnownMissing && infraredKnownMissing)
  const archivedVideoConfirmed =
    selectedTask?.hasVideo === true ||
    selectedTask?.hasInfraredVideo === true ||
    (archivedVideoReady && archivedVideoReadyTaskKey === archivedVideoTaskKey)

  const markArchivedVideoReady = () => {
    setArchivedVideoReady(true)
    setArchivedVideoReadyTaskKey(archivedVideoTaskKey)
  }

  useEffect(() => {
    if (sourceTab !== 'uav' && sourceTab !== 'archive') {
      setArchivedVideoMissing(false)
      setArchivedInfraredMissing(false)
      setArchivedVideoReady(false)
      setArchivedVideoReadyTaskKey('')
      return
    }
    setArchivedVideoReady(false)
    setArchivedVideoReadyTaskKey('')
    setArchivedVideoMissing(selectedTask?.hasVideo === false)
    setArchivedInfraredMissing(selectedTask?.hasInfraredVideo === false)
    setArchivedVideoLoadToken((n) => n + 1)
  }, [
    sourceTab,
    selectedTask?.inspectTaskId,
    selectedTask?.sceneName,
    selectedTask?.hasVideo,
    selectedTask?.hasInfraredVideo,
  ])

  useEffect(() => {
    if (sourceTab !== 'uav' && sourceTab !== 'archive') {
      setAlbumPhotos([])
      setAlbumError(null)
      setAlbumLoading(false)
      setSelectedPhotoName(null)
      return
    }
    const task = selectedTask
    if (!task?.inspectTaskId) {
      setAlbumPhotos([])
      setAlbumError(null)
      setAlbumLoading(false)
      setSelectedPhotoName(null)
      return
    }

    const ac = new AbortController()
    setAlbumLoading(true)
    setAlbumError(null)
    setSelectedPhotoName(null)
    void listInspectTaskAlbum(task.inspectTaskId, {
      scene_name: task.sceneName,
      signal: ac.signal,
    })
      .then((photos) => {
        if (ac.signal.aborted) return
        setAlbumPhotos(photos)
      })
      .catch((err) => {
        if (ac.signal.aborted) return
        setAlbumPhotos([])
        setAlbumError(err instanceof Error ? err.message : 'load_failed')
      })
      .finally(() => {
        if (!ac.signal.aborted) setAlbumLoading(false)
      })

    return () => ac.abort()
  }, [sourceTab, selectedTask?.inspectTaskId, selectedTask?.sceneName, selectedTask])

  useEffect(() => {
    if (sourceTab !== 'local') return
    setSelectedPhotoName((prev) => {
      if (!prev) return null
      return activePhotos.some((photo) => photo.id === prev) ? prev : null
    })
  }, [sourceTab, activePhotos])

  const selectedPhotoUrl = useMemo(() => {
    if (!selectedPhotoName) return ''
    if (sourceTab === 'local') return getLocalImageUrl(selectedPhotoName)
    if ((sourceTab === 'uav' || sourceTab === 'archive') && selectedTask?.inspectTaskId) {
      return getInspectTaskPhotoUrl(selectedTask.inspectTaskId, selectedPhotoName, {
        scene_name: selectedTask.sceneName,
      })
    }
    return ''
  }, [sourceTab, selectedTask?.inspectTaskId, selectedTask?.sceneName, selectedPhotoName])

  const photoPreviewOpen = Boolean(selectedPhotoUrl)
  const selectedPhotoIndex = useMemo(() => {
    if (!selectedPhotoName) return -1
    return activePhotos.findIndex((photo) => photo.id === selectedPhotoName)
  }, [activePhotos, selectedPhotoName])
  const canShowPrevPhoto = activePhotos.length > 1 && selectedPhotoIndex >= 0
  const canShowNextPhoto = canShowPrevPhoto

  const openPhotoPreview = (photoId: string) => {
    setSelectedPhotoName(photoId)
    photoZoomRef.current = 1
    setPhotoZoom(1)
    setPhotoOffset({ x: 0, y: 0 })
    setPhotoDragging(false)
    photoDragRef.current = null
  }

  const closePhotoPreview = () => {
    setSelectedPhotoName(null)
    photoZoomRef.current = 1
    setPhotoZoom(1)
    setPhotoOffset({ x: 0, y: 0 })
    setPhotoDragging(false)
    photoDragRef.current = null
  }

  const showAdjacentPhoto = (delta: -1 | 1) => {
    if (activePhotos.length === 0 || selectedPhotoIndex < 0) return
    const nextIndex = (selectedPhotoIndex + delta + activePhotos.length) % activePhotos.length
    const next = activePhotos[nextIndex]
    if (!next) return
    openPhotoPreview(next.id)
  }

  const adjustPhotoZoom = (next: number) => {
    const clamped = clampPhotoZoom(next)
    photoZoomRef.current = clamped
    setPhotoZoom(clamped)
    if (clamped <= 1) setPhotoOffset({ x: 0, y: 0 })
  }

  useEffect(() => {
    photoZoomRef.current = photoZoom
  }, [photoZoom])

  useEffect(() => {
    if (!photoPreviewOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePhotoPreview()
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        showAdjacentPhoto(-1)
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        showAdjacentPhoto(1)
        return
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        adjustPhotoZoom(photoZoomRef.current + PHOTO_ZOOM_STEP)
        return
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        adjustPhotoZoom(photoZoomRef.current - PHOTO_ZOOM_STEP)
        return
      }
      if (event.key === '0') {
        event.preventDefault()
        adjustPhotoZoom(1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [photoPreviewOpen, activePhotos, selectedPhotoIndex])

  useEffect(() => {
    if (!photoPreviewOpen) return
    const stage = photoStageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const delta = event.deltaY > 0 ? -PHOTO_ZOOM_STEP : PHOTO_ZOOM_STEP
      adjustPhotoZoom(photoZoomRef.current + delta)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [photoPreviewOpen])

  useEffect(() => {
    const container = pointcloudContainerRef.current
    if (!container) return

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x020617)
    pointcloudSceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000)
    camera.position.set(60, 60, 60)
    camera.lookAt(0, 0, 0)
    pointcloudCameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.domElement.className = 'inspection-data-pointcloud-canvas'
    container.appendChild(renderer.domElement)
    pointcloudRendererRef.current = renderer

    const controls = createSceneOrbitControls(camera, renderer.domElement)
    controls.target.set(0, 0, 0)
    pointcloudControlsRef.current = controls

    const grid = new THREE.GridHelper(240, 48, 0x4b5563, 0x1f2937)
    scene.add(grid)

    scene.add(new THREE.AmbientLight(0xffffff, 1))

    const group = new THREE.Group()
    scene.add(group)
    pointcloudGroupRef.current = group

    const updateSize = () => {
      const width = Math.max(container.clientWidth, 1)
      const height = Math.max(container.clientHeight, 1)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
    }
    updateSize()

    const resizeObserver = new ResizeObserver(() => updateSize())
    resizeObserver.observe(container)

    const tick = () => {
      controls.update()
      renderer.render(scene, camera)
      pointcloudRafRef.current = window.requestAnimationFrame(tick)
    }
    tick()

    return () => {
      window.cancelAnimationFrame(pointcloudRafRef.current)
      resizeObserver.disconnect()
      clearGroupChildren(pointcloudGroupRef.current)
      controls.dispose()
      detachOrbitControlsPointerGuards(renderer.domElement)
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement)
      renderer.dispose()
      pointcloudGroupRef.current = null
      pointcloudSceneRef.current = null
      pointcloudCameraRef.current = null
      pointcloudControlsRef.current = null
      pointcloudRendererRef.current = null
      setPointcloudRenderLoading(false)
      setPointcloudRenderError(null)
      setPointcloudLoadedCount(0)
    }
  }, [sourceTab])

  useEffect(() => {
    const group = pointcloudGroupRef.current
    if ((sourceTab !== 'uav' && sourceTab !== 'archive') || !group) return
    const task = selectedTask
    if (!task?.inspectTaskId) {
      loadSeqRef.current += 1
      clearGroupChildren(group)
      setPointcloudLoadedCount(0)
      setPointcloudLoading(false)
      setPointcloudError(null)
      setInspectPcdMissing(false)
      setPointcloudRenderLoading(false)
      setPointcloudRenderError(null)
      return
    }

    const seq = ++loadSeqRef.current
    const ac = new AbortController()
    const decoder = pcdDecoderRef.current
    const camera = pointcloudCameraRef.current
    const controls = pointcloudControlsRef.current
    let cancelled = false

    setPointcloudLoading(false)
    setPointcloudError(null)
    setInspectPcdMissing(false)
    setPointcloudRenderLoading(true)
    setPointcloudRenderError(null)
    setPointcloudLoadedCount(0)
    clearGroupChildren(group)

    void (async () => {
      try {
        const buffer = await getInspectTaskPcdArrayBuffer(task.inspectTaskId, {
          scene_name: task.sceneName,
          signal: ac.signal,
        })
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) return
        const points = decoder
          ? await decoder.decodePoints(buffer, {
              rotateToThreeYUp: true,
            })
          : null
        if (!points) throw new Error('decode_failed')
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) {
          const temp = new THREE.Group()
          temp.add(points as unknown as THREE.Object3D)
          clearGroupChildren(temp)
          return
        }
        group.add(points as unknown as THREE.Object3D)
        setPointcloudLoadedCount(1)
        if (camera && controls) {
          fitCameraToSceneContent({
            camera,
            controls,
            objects: [group],
            distanceMultiplier: 1.6,
          })
        }
        setPointcloudRenderLoading(false)
      } catch (err) {
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) return
        setPointcloudRenderLoading(false)
        const message = err instanceof Error ? err.message : 'load_failed'
        if (message === 'pcd_not_found') {
          setInspectPcdMissing(true)
          setPointcloudRenderError(null)
        } else {
          setInspectPcdMissing(false)
          setPointcloudRenderError(message === 'load_failed' ? '点云加载失败，请稍后重试' : message)
        }
      }
    })()

    return () => {
      cancelled = true
      ac.abort()
      loadSeqRef.current += 1
      setPointcloudRenderLoading(false)
    }
  }, [sourceTab, selectedTask?.inspectTaskId, selectedTask?.sceneName, selectedTask])

  useEffect(() => {
    const group = pointcloudGroupRef.current
    if (sourceTab !== 'local' || !group) return
    const pcdPath = selectedLocalPcdPath
    if (!pcdPath) {
      loadSeqRef.current += 1
      clearGroupChildren(group)
      setPointcloudLoadedCount(0)
      setPointcloudLoading(false)
      setPointcloudError(null)
      setPointcloudRenderLoading(false)
      setPointcloudRenderError(null)
      return
    }

    const seq = ++loadSeqRef.current
    const ac = new AbortController()
    const decoder = pcdDecoderRef.current
    const camera = pointcloudCameraRef.current
    const controls = pointcloudControlsRef.current
    let cancelled = false

    setPointcloudLoading(false)
    setPointcloudError(null)
    setPointcloudRenderLoading(true)
    setPointcloudRenderError(null)
    setPointcloudLoadedCount(0)
    clearGroupChildren(group)

    void (async () => {
      try {
        const buffer = await getLocalPcdArrayBuffer(pcdPath, { signal: ac.signal })
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) return
        const points = decoder
          ? await decoder.decodePoints(buffer, {
              rotateToThreeYUp: true,
            })
          : null
        if (!points) throw new Error('decode_failed')
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) {
          const temp = new THREE.Group()
          temp.add(points as unknown as THREE.Object3D)
          clearGroupChildren(temp)
          return
        }
        group.add(points as unknown as THREE.Object3D)
        setPointcloudLoadedCount(1)
        if (camera && controls) {
          fitCameraToSceneContent({
            camera,
            controls,
            objects: [group],
            distanceMultiplier: 1.6,
          })
        }
        setPointcloudRenderLoading(false)
      } catch (err) {
        if (cancelled || ac.signal.aborted || loadSeqRef.current !== seq) return
        setPointcloudRenderLoading(false)
        setPointcloudRenderError(err instanceof Error ? err.message : 'load_local_pcd_failed')
      }
    })()

    return () => {
      cancelled = true
      ac.abort()
      loadSeqRef.current += 1
      setPointcloudRenderLoading(false)
    }
  }, [sourceTab, selectedLocalPcdPath, localPcdLoadToken])

  const sourceOptions: Array<{ value: SourceTab; label: string }> = [
    { value: 'archive', label: '本机归档' },
    ...(uav ? [{ value: 'uav' as const, label: '当前无人机' }] : []),
    { value: 'local', label: '本地文件' },
  ]

  const pageDescription = uav
    ? `${uav.id} · ${uav.ip}:${uav.port}`
    : filterSceneKey
      ? `场景 ${filterSceneKey} · 浏览已归档的视频、点云与照片`
      : '浏览本机归档、本地文件或当前无人机的巡检结果'

  const renderTaskStatus = (status?: string) => {
    const resolved = resolveInspectStatus(status)
    if (!resolved) return null
    return (
      <UiStatusBadge tone={resolved.tone} title={status}>
        {resolved.label}
      </UiStatusBadge>
    )
  }

  return (
    <AppShell className="ui-v2 inspection-data-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="inspection-data-header"
        title="巡检归档"
        description={pageDescription}
        actions={
          <button
            type="button"
            className="ui-control ui-control--secondary inspection-data-back-btn"
            onClick={() => {
              if (uav) navigate(uavHref('/uav', uav), { state: { uav } })
              else navigate(-1)
            }}
          >
            {uav ? '返回 UAV 页面' : '返回'}
          </button>
        }
      >
        <UiSegmentedControl
          aria-label="巡检数据来源"
          value={sourceTab}
          options={sourceOptions}
          onChange={setSourceTab}
        />
      </UiPageHeader>

      <UiTextAlert open={!!loadError} className="inspection-data-error">
        数据加载失败：{loadError}
      </UiTextAlert>
      <UiTextAlert open={!!archiveActionError} className="inspection-data-error">
        {archiveActionError}
      </UiTextAlert>
      <UiTextAlert open={sourceTab === 'local' && !!localError} className="inspection-data-error">
        本机目录加载失败：{localError}
      </UiTextAlert>

      <SplitWorkbench className="inspection-data-main split-workbench--catalog-media" keepRow>
        <SidePanelPane className="ui-panel inspection-data-task-list">
          {sourceTab === 'local' ? (
            <>
              <div className="inspection-data-catalog-head">
                <h2>本地文件</h2>
                <div className="inspection-data-catalog-actions">
                  <button
                    type="button"
                    className="ui-control ui-control--text"
                    onClick={() => setLocalPath(localParentPath || null)}
                    disabled={!canGoUpInLocalExplorer || localLoading}
                  >
                    返回上级
                  </button>
                  <button
                    type="button"
                    className="ui-control ui-control--text"
                    onClick={() => setLocalReloadToken((n) => n + 1)}
                    disabled={localLoading}
                  >
                    刷新
                  </button>
                </div>
              </div>
              <p className="inspection-data-explorer-path" title={currentLocalPathText}>
                {currentLocalPathText}
              </p>
              <div className="ui-metric-row">
                <UiMetricCard label="文件夹" value={localLoading ? '…' : localFolderCount} />
                <UiMetricCard label="文件" value={localLoading ? '…' : localFileCount} />
              </div>
              {localLoading && (
                <UiEmptyState title="正在加载目录…" description="请稍候。" />
              )}
              {!localLoading && localEntries.length === 0 && (
                <UiEmptyState
                  title="当前目录为空"
                  description="返回上级目录，或切换到本机归档查看已同步结果。"
                />
              )}
              <div className="inspection-data-task-items inspection-data-explorer-items">
                {localEntries.map((entry) => (
                  <button
                    key={entry.fullPath}
                    type="button"
                    className={`inspection-data-task-item inspection-data-entry-item ${
                      entry.isDirectory
                        ? ''
                        : isPcdFile(entry.name) || isMp4File(entry.name) || isPngFile(entry.name)
                          ? 'media'
                          : 'disabled'
                    }`}
                    onClick={() => {
                      if (!entry.isDirectory) return
                      setLocalPath(entry.fullPath)
                    }}
                    onDoubleClick={() => {
                      if (entry.isDirectory) {
                        setLocalPath(entry.fullPath)
                        return
                      }
                      if (isPcdFile(entry.name)) {
                        setSelectedLocalPcdPath(entry.fullPath)
                        setSelectedLocalPcdName(entry.name)
                        setLocalPcdLoadToken((n) => n + 1)
                        return
                      }
                      if (isMp4File(entry.name)) {
                        setSelectedLocalVideoPath(entry.fullPath)
                        setSelectedLocalVideoName(entry.name)
                        setLocalVideoLoadToken((n) => n + 1)
                        return
                      }
                      if (isPngFile(entry.name)) {
                        openPhotoPreview(entry.fullPath)
                      }
                    }}
                    title={entry.fullPath}
                  >
                    <div className="inspection-data-task-subline">
                      <span className="inspection-data-entry-kind">
                        {entry.isDirectory ? '目录' : '文件'}
                      </span>
                      <span className="inspection-data-task-id">{entry.name}</span>
                      <span className="inspection-data-task-time">
                        {entry.isDirectory
                          ? '单击进入'
                          : isPcdFile(entry.name)
                            ? '双击加载点云'
                            : isMp4File(entry.name)
                              ? '双击播放视频'
                              : isPngFile(entry.name)
                                ? '双击预览照片'
                                : '不可预览'}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </>
          ) : sourceTab === 'archive' ? (
            <>
              <div className="inspection-data-catalog-head">
                <h2>场景与任务</h2>
                <button
                  type="button"
                  className="ui-control ui-control--text"
                  disabled={loadingTasks || deletingArchives}
                  onClick={() => setArchiveReloadToken((n) => n + 1)}
                >
                  刷新
                </button>
              </div>

              <div className="inspection-data-archive-toolbar">
                <label className="inspection-data-archive-scene">
                  <span className="inspection-data-field-label">场景</span>
                  <select
                    value={selectedArchiveSceneKey}
                    disabled={loadingTasks || archiveSceneKeys.length === 0 || deletingArchives}
                    onChange={(e) => {
                      setSelectedArchiveSceneKey(e.target.value)
                      exitArchiveSelectMode()
                    }}
                  >
                    {archiveSceneKeys.length === 0 ? (
                      <option value="">暂无场景</option>
                    ) : (
                      archiveSceneKeys.map((sk) => (
                        <option key={sk} value={sk}>
                          {sk}
                        </option>
                      ))
                    )}
                  </select>
                </label>
                {!archiveSelectMode ? (
                  <button
                    type="button"
                    className="ui-control ui-control--secondary"
                    disabled={sceneArchiveTasks.length === 0 || deletingArchives}
                    onClick={() => setArchiveSelectMode(true)}
                  >
                    选择
                  </button>
                ) : (
                  <>
                    <label className="inspection-data-archive-checkall">
                      <input
                        type="checkbox"
                        checked={allSceneTasksChecked}
                        disabled={sceneArchiveTasks.length === 0 || deletingArchives}
                        onChange={toggleCheckAllSceneArchives}
                      />
                      全选
                    </label>
                    <button
                      type="button"
                      className="ui-control ui-control--text"
                      disabled={deletingArchives}
                      onClick={exitArchiveSelectMode}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="ui-control ui-control--danger-soft inspection-data-archive-delete-btn"
                      disabled={checkedArchiveKeys.length === 0 || deletingArchives}
                      onClick={() => void handleDeleteCheckedArchives()}
                    >
                      {deletingArchives
                        ? '删除中…'
                        : `删除${checkedArchiveKeys.length ? ` (${checkedArchiveKeys.length})` : ''}`}
                    </button>
                  </>
                )}
              </div>

              <div className="ui-metric-row">
                <UiMetricCard
                  label="本场景任务"
                  value={loadingTasks ? '…' : sceneArchiveTasks.length}
                />
              </div>

              {loadingTasks && (
                <UiEmptyState title="正在加载归档…" description="正在读取本机巡检归档目录。" />
              )}
              {!loadingTasks && archiveSceneKeys.length === 0 && (
                <UiEmptyState
                  title="暂无本机归档"
                  description="完成巡检并同步后，任务会出现在这里。也可以切换到本地文件浏览磁盘。"
                />
              )}
              {!loadingTasks && selectedArchiveSceneKey && sceneArchiveTasks.length === 0 && (
                <UiEmptyState
                  title="该场景暂无任务"
                  description="换一个场景，或切换数据来源继续查看。"
                />
              )}
              <div className="inspection-data-task-items">
                {sceneArchiveTasks.map((task) => {
                  const checked = checkedArchiveKeys.includes(task.key)
                  return (
                    <div
                      key={task.key}
                      className={`inspection-data-task-item inspection-data-archive-item ${
                        selectedTaskKey === task.key ? 'active' : ''
                      }`}
                    >
                      {archiveSelectMode && (
                        <label className="inspection-data-archive-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={deletingArchives}
                            onChange={() => toggleArchiveChecked(task.key)}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        className="inspection-data-archive-select"
                        onClick={() => setSelectedTaskKey(task.key)}
                        title={task.inspectTaskId}
                      >
                        <div className="inspection-data-task-card">
                          <div className="inspection-data-task-card-top">
                            <div className="inspection-data-task-card-line primary">{task.pairLine}</div>
                            {renderTaskStatus(task.status)}
                          </div>
                          <div className="inspection-data-task-card-line">{task.timeLine}</div>
                          {(task.hasVideo || task.hasInfraredVideo) && (
                            <div className="inspection-data-task-cameras" aria-label="归档录像">
                              {task.hasVideo ? <span>可见光</span> : null}
                              {task.hasInfraredVideo ? <span>红外</span> : null}
                            </div>
                          )}
                          <div className="inspection-data-task-card-line muted">{task.idLine}</div>
                        </div>
                      </button>
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <>
              <div className="inspection-data-catalog-head">
                <h2>当前无人机任务</h2>
              </div>
              <div className="ui-metric-row">
                <UiMetricCard label="任务数" value={loadingTasks ? '…' : activeTasks.length} />
              </div>
              {loadingTasks && (
                <UiEmptyState title="正在加载任务索引…" description="正在从当前无人机读取巡检记录。" />
              )}
              {!loadingTasks && activeTasks.length === 0 && (
                <UiEmptyState
                  title="暂无任务索引"
                  description="该无人机还没有巡检任务记录。可切换到本机归档查看已同步结果。"
                />
              )}
              <div className="inspection-data-task-items">
                {activeTasks.map((task) => (
                  <button
                    key={task.key}
                    type="button"
                    className={`inspection-data-task-item ${selectedTaskKey === task.key ? 'active' : ''}`}
                    onClick={() => setSelectedTaskKey(task.key)}
                    title={task.inspectTaskId}
                  >
                    <div className="inspection-data-task-card">
                      <div className="inspection-data-task-card-top">
                        <div className="inspection-data-task-card-line primary">{task.pairLine}</div>
                        {renderTaskStatus(task.status)}
                      </div>
                      <div className="inspection-data-task-card-line">{task.timeLine}</div>
                      <div className="inspection-data-task-card-line muted">{task.idLine}</div>
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </SidePanelPane>

        <section className="inspection-data-panels">
          <UiPanel className="inspection-data-panel--video" title="视频">
            {sourceTab === 'uav' || sourceTab === 'archive' ? (
              <>
                {!selectedTask ? (
                  <UiEmptyState
                    title="尚未选择任务"
                    description="在左侧选择一条巡检任务后，这里会播放归档视频。"
                  />
                ) : archivedVideoUnavailable ? (
                  <UiEmptyState
                    title="暂无归档视频"
                    description="该任务没有归档录像。"
                  />
                ) : (
                  <div className="inspection-data-video-wrap">
                    {!archivedVideoConfirmed && (
                      <UiEmptyState overlay title="正在加载视频…" description="准备播放归档录像。" />
                    )}
                    <RecordedCameraVideo
                      visibleSrc={archivedVideoUrl}
                      infraredSrc={archivedInfraredVideoUrl}
                      visibleAvailable={selectedTask.hasVideo !== false && !archivedVideoMissing}
                      infraredAvailable={selectedTask.hasInfraredVideo !== false && !archivedInfraredMissing}
                      videoClassName="inspection-data-local-video"
                      reloadToken={archivedVideoLoadToken}
                      onVisibleLoaded={markArchivedVideoReady}
                      onInfraredLoaded={markArchivedVideoReady}
                      onVisibleError={() => setArchivedVideoMissing(true)}
                      onInfraredError={() => setArchivedInfraredMissing(true)}
                    />
                  </div>
                )}
              </>
            ) : (
              <>
                {selectedLocalVideoPath ? (
                  <>
                    <div className="inspection-data-video-wrap">
                      <video
                        key={`${localVideoUrl}-${localVideoLoadToken}`}
                        className="inspection-data-local-video"
                        src={localVideoUrl}
                        controls
                        preload="metadata"
                      />
                    </div>
                    <p className="inspection-data-meta-line">
                      本机视频：{selectedLocalVideoName || selectedLocalVideoPath}
                    </p>
                  </>
                ) : (
                  <UiEmptyState
                    title="尚未选择视频"
                    description="在左侧双击 .mp4 文件，即可在此处播放。"
                  />
                )}
              </>
            )}
          </UiPanel>

          <UiPanel
            className="inspection-data-panel--pointcloud"
            title="点云"
            actions={
              pointcloudLoadedCount > 0 && !pointcloudRenderLoading ? (
                <UiStatusBadge tone="success">已加载</UiStatusBadge>
              ) : null
            }
          >
            <div className="inspection-data-pointcloud-view-wrap">
              <div ref={pointcloudContainerRef} className="inspection-data-pointcloud-viewer" />
              {(sourceTab === 'uav' || sourceTab === 'archive') && !selectedTask && (
                <UiEmptyState
                  overlay
                  title="尚未选择任务"
                  description="选择左侧任务以查看点云。"
                />
              )}
              {(sourceTab === 'uav' || sourceTab === 'archive') &&
                selectedTask &&
                inspectPcdMissing &&
                !pointcloudRenderLoading && (
                  <UiEmptyState
                    overlay
                    title="暂无归档点云"
                    description="该任务没有点云.pcd 文件。"
                  />
                )}
              {sourceTab === 'local' && !selectedLocalPcdPath && (
                <UiEmptyState overlay title="尚未加载点云" description="双击左侧 .pcd 文件以加载。" />
              )}
              {pointcloudRenderLoading && (
                <UiEmptyState overlay subtle title="正在加载点云…" description="解码并渲染到三维场景。" />
              )}
            </div>
            {pointcloudLoading && <p className="inspection-data-muted">正在加载点云…</p>}
            {!pointcloudLoading && pointcloudError && (
              <UiEmptyState title="点云加载失败" description={pointcloudError} />
            )}
            {!pointcloudLoading && !pointcloudError && pointcloudRenderError && (
              <UiEmptyState title="点云不可用" description={pointcloudRenderError} />
            )}
          </UiPanel>

          <UiPanel
            className="inspection-data-panel--photos"
            title="照片"
            meta={activePhotos.length > 0 ? `${activePhotos.length} 张` : undefined}
          >
            {sourceTab === 'uav' || sourceTab === 'archive' ? (
              <>
                {!selectedTask ? (
                  <UiEmptyState
                    title="尚未选择任务"
                    description="选择左侧任务后可浏览相册照片。"
                  />
                ) : albumLoading ? (
                  <UiEmptyState title="正在加载相册…" description="读取 inspect-result/相册。" />
                ) : albumError ? (
                  <UiEmptyState
                    title="相册加载失败"
                    description={albumError === 'load_failed' ? '请稍后重试' : albumError}
                  />
                ) : activePhotos.length === 0 ? (
                  <UiEmptyState
                    title="相册为空"
                    description="该任务暂无 PNG 照片（inspect-result/相册/*.png）。"
                  />
                ) : (
                  <>
                    <div className="inspection-data-photo-grid">
                      {activePhotos.map((photo) => {
                        const thumbUrl = getInspectTaskPhotoUrl(selectedTask.inspectTaskId, photo.id, {
                          scene_name: selectedTask.sceneName,
                        })
                        const active = selectedPhotoName === photo.id
                        return (
                          <button
                            key={photo.id}
                            type="button"
                            className={`inspection-data-photo-thumb ${active ? 'active' : ''}`}
                            onClick={() => openPhotoPreview(photo.id)}
                            title={photo.name}
                          >
                            <img src={thumbUrl} alt={photo.name} loading="lazy" />
                            <span>{photo.name}</span>
                          </button>
                        )
                      })}
                    </div>
                    <p className="inspection-data-muted">点击缩略图预览原图，支持缩放与左右切换。</p>
                  </>
                )}
              </>
            ) : activePhotos.length === 0 ? (
              <UiEmptyState
                title="当前目录没有照片"
                description="进入含 PNG 的文件夹（如 inspect-result/相册），或双击左侧 .png 预览。"
              />
            ) : (
              <>
                <div className="inspection-data-photo-grid">
                  {activePhotos.map((photo) => {
                    const thumbUrl = getLocalImageUrl(photo.id)
                    const active = selectedPhotoName === photo.id
                    return (
                      <button
                        key={photo.id}
                        type="button"
                        className={`inspection-data-photo-thumb ${active ? 'active' : ''}`}
                        onClick={() => openPhotoPreview(photo.id)}
                        title={photo.name}
                      >
                        <img src={thumbUrl} alt={photo.name} loading="lazy" />
                        <span>{photo.name}</span>
                      </button>
                    )
                  })}
                </div>
                <p className="inspection-data-muted">
                  索引当前目录下的 .png；切换文件夹后列表会更新。点击缩略图预览，支持缩放与切换。
                </p>
              </>
            )}
          </UiPanel>
        </section>
      </SplitWorkbench>

      <UiModal
        open={photoPreviewOpen}
        backdropClassName="inspection-data-photo-modal-backdrop"
        panelClassName="inspection-data-photo-modal"
        role="dialog"
        ariaModal
        onBackdropClick={closePhotoPreview}
      >
        <div className="inspection-data-photo-modal-head">
          <div>
            <h2 className="inspection-data-photo-modal-title">{selectedPhotoLabel || '照片预览'}</h2>
            <p className="inspection-data-photo-modal-subtitle">
              {selectedPhotoIndex >= 0 ? `${selectedPhotoIndex + 1} / ${activePhotos.length}` : null}
            </p>
          </div>
          <div className="inspection-data-photo-modal-toolbar">
            <button type="button" className="ui-control ui-control--secondary inspection-data-photo-modal-close" onClick={closePhotoPreview}>
              关闭
            </button>
          </div>
        </div>
        <div
          ref={photoStageRef}
          className={`inspection-data-photo-modal-stage${photoDragging ? ' is-dragging' : ''}`}
          onPointerDown={(event) => {
            if (photoZoom <= 1) return
            const target = event.target as HTMLElement | null
            if (target?.closest?.('.inspection-data-photo-modal-nav')) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setPhotoDragging(true)
            photoDragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              originX: photoOffset.x,
              originY: photoOffset.y,
            }
          }}
          onPointerMove={(event) => {
            const drag = photoDragRef.current
            if (!drag || drag.pointerId !== event.pointerId) return
            setPhotoOffset({
              x: drag.originX + (event.clientX - drag.startX),
              y: drag.originY + (event.clientY - drag.startY),
            })
          }}
          onPointerUp={(event) => {
            if (photoDragRef.current?.pointerId === event.pointerId) {
              photoDragRef.current = null
              setPhotoDragging(false)
            }
          }}
          onPointerCancel={() => {
            photoDragRef.current = null
            setPhotoDragging(false)
          }}
        >
          {canShowPrevPhoto && (
            <button
              type="button"
              className="inspection-data-photo-modal-nav prev"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => showAdjacentPhoto(-1)}
              aria-label="上一张"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M14.5 5.5 8 12l6.5 6.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {selectedPhotoUrl ? (
            <img
              className="inspection-data-photo-modal-image"
              src={selectedPhotoUrl}
              alt={selectedPhotoLabel || '照片预览'}
              draggable={false}
              style={{
                transform: `translate(${photoOffset.x}px, ${photoOffset.y}px) scale(${photoZoom})`,
                cursor: photoZoom > 1 ? (photoDragging ? 'grabbing' : 'grab') : 'default',
              }}
            />
          ) : null}
          {canShowNextPhoto && (
            <button
              type="button"
              className="inspection-data-photo-modal-nav next"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => showAdjacentPhoto(1)}
              aria-label="下一张"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M9.5 5.5 16 12l-6.5 6.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </div>
      </UiModal>
    </AppShell>
  )
}

export default InspectionDataPage
