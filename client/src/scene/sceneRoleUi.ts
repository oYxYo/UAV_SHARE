import type { SceneSummary } from '../api/scenes'

export type SceneRoleKey = 'mission' | 'preview' | 'refined'

/** 各界面统一的场景角色文案 */
export const SCENE_ROLE = {
  mission: {
    key: 'mission' as const,
    label: '任务场景',
    shortLabel: '任务',
    description: '已从无人机同步，可用于创建航线与巡检任务',
  },
  preview: {
    key: 'preview' as const,
    label: '预览场景',
    shortLabel: '预览',
    description: '仅可浏览，不可用于创建航线或巡检任务',
  },
  refined: {
    key: 'refined' as const,
    label: '优化场景',
    shortLabel: '优化',
    description: '已完成点云优化，查看与航线规划优先使用这份点云',
  },
} as const

/** 各界面统一的提示文案 */
export const SCENE_UI_TEXT = {
  emptyMissionList: '暂无任务场景，请先在 UAV 页面同步',
  selectMissionPlaceholder: '选择已同步的任务场景…',
  emptyRouteSceneList: '暂无可规划场景。需要任务点云或优化点云，仅有预览点云不能创建航线。',
  selectRouteScenePlaceholder: '选择任务或优化场景…',
  syncDescription: (uncPath: string) =>
    `从 ${uncPath} 备份机载场景至本机；备份后标记为「任务场景」，方可创建航线与巡检任务。`,
  mappingFinishedHint:
    '地图已保存为「预览场景」。请连接无人机网络文件夹，在 UAV 页面「同步场景」后再规划航线或巡检任务。',
  emptySceneCatalog: '暂无场景（建图生成预览场景，或 UAV 同步生成任务场景后可见）',
} as const

export function sceneRolesFromSummary(scene: SceneSummary): SceneRoleKey[] {
  const roles: SceneRoleKey[] = []
  if (scene.mission.available) roles.push('mission')
  if (scene.refined?.available) roles.push('refined')
  if (scene.preview.available) roles.push('preview')
  return roles
}

export function pickScenePcdRole(scene: SceneSummary): 'mission' | 'preview' {
  return scene.mission.available ? 'mission' : 'preview'
}

/** 航线规划用的点云：有优化结果时只用优化点云，否则用任务点云。仅预览不可用。 */
export function routePlanningCloud(scene: SceneSummary): {
  usable: boolean
  refined: boolean
  pcdSize: number | null | undefined
} {
  if (scene.refined?.available) {
    return { usable: true, refined: true, pcdSize: scene.refined.pcdSize }
  }
  if (scene.mission.available) {
    return { usable: true, refined: false, pcdSize: scene.mission.pcdSize }
  }
  return { usable: false, refined: false, pcdSize: null }
}
