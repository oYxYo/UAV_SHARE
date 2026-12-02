/** 与 server/sceneStorage.sanitizeSceneKey 规则一致 */
export function mapNameToSceneKey(name: string): string {
  let s = String(name || '').trim()
  s = s.replace(/\.pcd$/i, '')
  s = s
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return s || 'default_scene'
}
