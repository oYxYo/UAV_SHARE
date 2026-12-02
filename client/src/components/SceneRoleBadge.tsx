import React from 'react'
import { SCENE_ROLE, type SceneRoleKey } from '../scene/sceneRoleUi'
import './SceneRoleBadge.css'

export type SceneRoleBadgeProps = {
  role: SceneRoleKey
  /** sm：表格/选项；md：标题旁 */
  size?: 'sm' | 'md'
  /** 显示完整名称，如「任务场景」；默认短名，如「任务」 */
  fullLabel?: boolean
  className?: string
}

export const SceneRoleBadge: React.FC<SceneRoleBadgeProps> = ({
  role,
  size = 'sm',
  fullLabel = false,
  className = '',
}) => {
  const meta = SCENE_ROLE[role]
  const text = fullLabel ? meta.label : meta.shortLabel
  return (
    <span
      className={`scene-role-badge scene-role-badge--${role} scene-role-badge--${size} ${className}`.trim()}
      title={meta.description}
      aria-label={meta.label}
    >
      {text}
    </span>
  )
}

export type SceneRoleBadgeGroupProps = {
  roles: SceneRoleKey[]
  size?: 'sm' | 'md'
  fullLabel?: boolean
  className?: string
}

export const SceneRoleBadgeGroup: React.FC<SceneRoleBadgeGroupProps> = ({
  roles,
  size = 'sm',
  fullLabel = false,
  className = '',
}) => {
  if (roles.length === 0) return <span className="scene-role-badge-empty">—</span>
  return (
    <span className={`scene-role-badge-group ${className}`.trim()}>
      {roles.map((role) => (
        <SceneRoleBadge key={role} role={role} size={size} fullLabel={fullLabel} />
      ))}
    </span>
  )
}

export type SceneRoleCalloutProps = {
  role: SceneRoleKey
  children: React.ReactNode
  className?: string
}

/** 带角色色条的说明块（建图完成提示、同步说明等） */
export const SceneRoleCallout: React.FC<SceneRoleCalloutProps> = ({ role, children, className = '' }) => (
  <div className={`scene-role-callout scene-role-callout--${role} ${className}`.trim()} role="note">
    <SceneRoleBadge role={role} size="sm" fullLabel />
    <span className="scene-role-callout-text">{children}</span>
  </div>
)
