import React, { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import './UserGuidePage.css'
import { AppShell } from '../components/layout'
import { UiPageHeader, UiStatusBadge, UiTextAlert } from '../components/ui'

export type GuideSectionId =
  | 'overview'
  | 'connect'
  | 'console'
  | 'workflow'
  | 'features'
  | 'archive'
  | 'tips'

export const GUIDE_SECTIONS: { id: GuideSectionId; label: string; anchor: string }[] = [
  { id: 'overview', label: '系统概览', anchor: 'guide-overview' },
  { id: 'connect', label: '接入无人机', anchor: 'guide-connect' },
  { id: 'console', label: '设备控制台', anchor: 'guide-console' },
  { id: 'workflow', label: '推荐流程', anchor: 'guide-workflow' },
  { id: 'features', label: '功能说明', anchor: 'guide-features' },
  { id: 'archive', label: '巡检归档', anchor: 'guide-archive' },
  { id: 'tips', label: '注意事项', anchor: 'guide-tips' },
]

const COMPACT_MQ = '(max-width: 1023px)'
const REDUCED_MOTION_MQ = '(prefers-reduced-motion: reduce)'

function sectionIdFromAnchor(anchorId: string): GuideSectionId | null {
  const raw = anchorId.replace(/^guide-/, '')
  return GUIDE_SECTIONS.some((s) => s.id === raw) ? (raw as GuideSectionId) : null
}

function pickActiveByGeometry(root: Element | null): GuideSectionId | null {
  const rootRect = root
    ? root.getBoundingClientRect()
    : ({ top: 0, height: window.innerHeight } as DOMRect)
  const probeY = rootRect.top + Math.min(112, Math.max(48, rootRect.height * 0.18))

  let current: GuideSectionId | null = null
  for (const section of GUIDE_SECTIONS) {
    const el = document.getElementById(section.anchor)
    if (!el) continue
    if (el.getBoundingClientRect().top <= probeY + 2) current = section.id
  }
  return current
}

const UserGuidePage = () => {
  const navigate = useNavigate()
  const [activeId, setActiveId] = useState<GuideSectionId>('overview')
  const [compactNavOpen, setCompactNavOpen] = useState(false)
  const contentRef = useRef<HTMLElement | null>(null)
  const ratiosRef = useRef<Map<string, number>>(new Map())
  const navLockRef = useRef(false)
  const navLockTimerRef = useRef<number | null>(null)
  const compactRef = useRef(false)

  useEffect(() => {
    const mq = window.matchMedia(COMPACT_MQ)
    const syncCompact = () => {
      compactRef.current = mq.matches
    }
    syncCompact()
    mq.addEventListener('change', syncCompact)
    return () => mq.removeEventListener('change', syncCompact)
  }, [])

  useEffect(() => {
    const nodes = GUIDE_SECTIONS.map((s) => document.getElementById(s.anchor)).filter(
      (el): el is HTMLElement => Boolean(el),
    )
    if (nodes.length === 0) return

    const getScrollRoot = (): Element | null => (compactRef.current ? null : contentRef.current)

    const commitActive = () => {
      if (navLockRef.current) return

      let bestId: GuideSectionId | null = null
      let bestRatio = 0
      for (const section of GUIDE_SECTIONS) {
        const ratio = ratiosRef.current.get(section.id) ?? 0
        if (ratio > bestRatio) {
          bestRatio = ratio
          bestId = section.id
        }
      }

      const next =
        bestId && bestRatio > 0 ? bestId : pickActiveByGeometry(getScrollRoot()) ?? bestId
      if (next) setActiveId((prev) => (prev === next ? prev : next))
    }

    let observer: IntersectionObserver | null = null
    let scrollTarget: Element | Window = window

    const bindScroll = () => {
      const root = getScrollRoot()
      scrollTarget = root ?? window
      scrollTarget.addEventListener('scroll', commitActive, { passive: true })
    }

    const unbindScroll = () => {
      scrollTarget.removeEventListener('scroll', commitActive)
    }

    const setupObserver = () => {
      observer?.disconnect()
      ratiosRef.current = new Map()
      unbindScroll()

      const root = getScrollRoot()
      if (typeof IntersectionObserver === 'undefined') {
        bindScroll()
        commitActive()
        return
      }

      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const id = sectionIdFromAnchor(entry.target.id)
            if (!id) continue
            ratiosRef.current.set(id, entry.isIntersecting ? entry.intersectionRatio : 0)
          }
          commitActive()
        },
        {
          root,
          rootMargin: '-12% 0px -58% 0px',
          threshold: [0, 0.12, 0.28, 0.45, 0.65, 0.85, 1],
        },
      )

      for (const node of nodes) observer.observe(node)
      bindScroll()
      commitActive()
    }

    setupObserver()

    const mq = window.matchMedia(COMPACT_MQ)
    const onBreakpoint = () => {
      setupObserver()
    }
    mq.addEventListener('change', onBreakpoint)
    window.addEventListener('resize', commitActive)

    return () => {
      observer?.disconnect()
      unbindScroll()
      mq.removeEventListener('change', onBreakpoint)
      window.removeEventListener('resize', commitActive)
      if (navLockTimerRef.current != null) {
        window.clearTimeout(navLockTimerRef.current)
        navLockTimerRef.current = null
      }
    }
  }, [])

  const scrollTo = (id: GuideSectionId) => {
    const section = GUIDE_SECTIONS.find((s) => s.id === id)
    const el = section ? document.getElementById(section.anchor) : null
    setActiveId(id)
    navLockRef.current = true
    if (navLockTimerRef.current != null) window.clearTimeout(navLockTimerRef.current)
    navLockTimerRef.current = window.setTimeout(() => {
      navLockRef.current = false
      navLockTimerRef.current = null
    }, 900)
    setCompactNavOpen(false)

    if (!el) return
    const reduceMotion = window.matchMedia(REDUCED_MOTION_MQ).matches
    el.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    })
  }

  const activeLabel = GUIDE_SECTIONS.find((s) => s.id === activeId)?.label ?? '系统概览'

  return (
    <AppShell className="ui-v2 user-guide-page app-shell--centered app-shell--scrollable-sm">
      <UiPageHeader
        className="user-guide-header"
        title="使用指引"
        description="了解设备接入、任务操作与结果查看"
        actions={
          <button
            type="button"
            className="ui-control ui-control--secondary user-guide-back"
            onClick={() => navigate('/')}
          >
            返回首页
          </button>
        }
      />

      <div className="user-guide-layout">
        <nav className="user-guide-toc" aria-label="使用指引目录">
          <div className="user-guide-toc-desktop">
            <p className="user-guide-toc-heading">目录</p>
            <ul className="user-guide-toc-list">
              {GUIDE_SECTIONS.map((section) => {
                const current = activeId === section.id
                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      className={`user-guide-toc-item${current ? ' is-active' : ''}`}
                      aria-current={current ? 'true' : undefined}
                      onClick={() => scrollTo(section.id)}
                    >
                      {section.label}
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>

          <details
            className="user-guide-toc-compact"
            open={compactNavOpen}
            onToggle={(e) => setCompactNavOpen((e.target as HTMLDetailsElement).open)}
          >
            <summary className="user-guide-toc-summary">
              目录 · 当前：{activeLabel}
            </summary>
            <ul className="user-guide-toc-list">
              {GUIDE_SECTIONS.map((section) => {
                const current = activeId === section.id
                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      className={`user-guide-toc-item${current ? ' is-active' : ''}`}
                      aria-current={current ? 'true' : undefined}
                      onClick={() => scrollTo(section.id)}
                    >
                      {section.label}
                    </button>
                  </li>
                )
              })}
            </ul>
          </details>
        </nav>

        <article ref={contentRef} className="user-guide-content" aria-label="使用指引正文">
          <section id="guide-overview" className="user-guide-section" aria-labelledby="guide-overview-title">
            <h2 id="guide-overview-title">系统概览</h2>
            <p>
              本系统用于登记与连接无人机，并完成环境建图、航线规划、自动巡检与结果归档。首页负责设备总览与接入；点击已登记设备卡片进入控制台后，可进入各项任务页。
            </p>
            <ol className="user-guide-steps">
              <li>在首页「添加无人机」手动登记，或在蓝牙服务可用时通过附近设备配网。</li>
              <li>打开设备卡片，确认设备通信状态为「已连接」。</li>
              <li>按「扫描地图 → 创建航线 → 巡检任务」完成一次软件侧业务闭环。</li>
              <li>在控制台「巡检归档」或首页「巡检归档」中回看结果。</li>
            </ol>
            <UiTextAlert open className="user-guide-callout user-guide-callout--info">
              下列推荐流程描述的是网页操作顺序，不是可跳过前置条件的飞行指令链；起飞、建图与飞行安全仍以现场与机载系统为准。
            </UiTextAlert>
          </section>

          <section id="guide-connect" className="user-guide-section" aria-labelledby="guide-connect-title">
            <h2 id="guide-connect-title">接入无人机</h2>

            <h3>方式一：手动添加（始终可用）</h3>
            <ol className="user-guide-steps">
              <li>在首页点击「添加无人机」。</li>
              <li>
                分别填写「显示名称」「机身序列号」「IP 或主机名」「端口号」，然后点「确认」。
              </li>
              <li>
                提交后弹窗会显示连接中；需等待设备状态变为「已连接」才可使用。发送成功不等于连接完成，超时或失败请按页面提示检查 SN／地址／后端服务。
              </li>
            </ol>

            <h3>方式二：蓝牙配网（可选）</h3>
            <p>
              蓝牙配网依赖本机服务是否启用。仅当服务支持时，首页才会出现「附近可配网设备」区域；发现蓝牙设备不等于已可执行任务。若没有该区域，请使用手动添加。
            </p>
            <ol className="user-guide-steps">
              <li>在「附近可配网设备」中点击「扫描」或「重新扫描」。</li>
              <li>在目标设备行点击「连接」，打开「下发 Wi-Fi 凭据」。</li>
              <li>填写 Wi-Fi 名称（SSID）与密码后点「确认连接」。</li>
              <li>配网成功后，设备会出现在「已登记无人机」列表；仍需确认其连接状态。</li>
            </ol>
            <UiTextAlert open className="user-guide-callout user-guide-callout--info">
              Wi-Fi 密码留空时：若服务端已配置默认密码，页面提示「留空则使用服务端默认密码」；否则提示「留空则按服务端配置处理」。不要假设留空一定代表开放网络。
            </UiTextAlert>

            <h3>移除设备</h3>
            <ol className="user-guide-steps">
              <li>在设备卡片上点「删除」，打开「删除无人机」确认框。</li>
              <li>默认仅断开连接并移出列表：点「确认移出列表」。</li>
              <li>
                若勾选「同时清除本机业务数据」，需再点「下一步」，并在「确认清除业务数据」中二次确认「确认清除并移出」。
              </li>
            </ol>
            <UiTextAlert open className="user-guide-callout user-guide-callout--warning">
              清除范围为本机飞行日志、巡检任务索引与录像任务索引，不可恢复；场景点云目录不在清除范围内。有任务执行中时不可删除。操作没有撤销入口。
            </UiTextAlert>
          </section>

          <section id="guide-console" className="user-guide-section" aria-labelledby="guide-console-title">
            <h2 id="guide-console-title">设备控制台</h2>
            <p>
              点击首页已登记设备卡片进入控制台。顶部可查看设备通信、电量、任务状态、飞行状态与位置等信息；设备通信状态与共享目录是否可达相互独立。
            </p>
            <ul className="user-guide-bullets">
              <li>
                <strong>设备信息</strong>：可修改显示名称并确认保存；不会修改机身序列号。可查看 SN／IP／端口。
              </li>
              <li>
                <strong>低电量行为</strong>：选择电量过低时「返航」或「降落」。这是策略设置，不会立即发送返航或降落命令。
              </li>
              <li>
                <strong>灯光亮度</strong>：0–5 整数档位；修改后会立即提交。失败或回滚以页面反馈为准。
              </li>
              <li>
                <strong>RTK 配置</strong>：手动填写服务地址、端口、挂载点、账号和密码，可选启用 TLS。仅在无人机未解锁且没有任务时可以保存。保存后下次启动或重启 RTK 客户端才生效，不表示已经联网或获得固定解。密码不会留在页面上。
              </li>
              <li>
                <strong>场景同步</strong>：先对比、再勾选、再确认，不会一键全量自动同步。
                <ul>
                  <li>「同步场景」：无人机共享目录 → 本机资源库。</li>
                  <li>「备份到无人机」：比较本机 refined 与机载点云的校验文件，不一致时用 refined 中的点云、校验文件和 vynor 覆盖机载同名内容（不含航线／视频／归档／metadatas）。</li>
                </ul>
              </li>
            </ul>
            <p>工作入口（进入对应任务页）：巡检任务、创建航线、扫描地图、地图与航线、巡检归档、手动飞行、飞行日志。</p>
            <div className="user-guide-badge-row">
              <UiStatusBadge tone="neutral">遥控器配对 · 暂未接入</UiStatusBadge>
              <UiStatusBadge tone="neutral">返回机场 · 暂未接入</UiStatusBadge>
            </div>
            <UiTextAlert open className="user-guide-callout user-guide-callout--info">
              「返回机场」入口当前不可用，不会下发返航命令。其它页面中的「返航」按钮是已接入的飞行安全操作，二者不要混用。
            </UiTextAlert>
          </section>

          <section id="guide-workflow" className="user-guide-section" aria-labelledby="guide-workflow-title">
            <h2 id="guide-workflow-title">推荐流程</h2>
            <p className="user-guide-lede">
              以下为软件操作顺序，用于组织页面跳转；不构成可跳过条件的飞行指令，也不提供网页起飞或驾驶。
            </p>
            <ol className="user-guide-flow">
              <li className="user-guide-flow-step">
                <span className="user-guide-flow-num" aria-hidden="true">
                  1
                </span>
                <div>
                  <h3>扫描地图</h3>
                  <p>
                    在「开始建图」流程中填写建图名称（可勾选无人机端录像），确认后再开始采集；结束后使用「结束建图」收束。本页提供实时监看与返航／降落，不提供网页起飞。
                  </p>
                </div>
              </li>
              <li className="user-guide-flow-step">
                <span className="user-guide-flow-num" aria-hidden="true">
                  2
                </span>
                <div>
                  <h3>创建航线</h3>
                  <p>
                    在点云场景上编辑航点 →「优化航线」预览 → 查看检测结果 → 用户确认保存／下发。保存到资源库与成功下发到 UAV 是两步结果。
                  </p>
                </div>
              </li>
              <li className="user-guide-flow-step">
                <span className="user-guide-flow-num" aria-hidden="true">
                  3
                </span>
                <div>
                  <h3>巡检任务</h3>
                  <p>
                    配置草稿 →「加入队列」（不会立即执行）→ 在队列中「开始执行」。可实时跟随点云／视频，必要时使用返航或降落。
                  </p>
                </div>
              </li>
              <li className="user-guide-flow-step">
                <span className="user-guide-flow-num" aria-hidden="true">
                  4
                </span>
                <div>
                  <h3>查看结果</h3>
                  <p>在「巡检归档」中按「本机归档」「本地文件」或（有选中 UAV 时）「当前无人机」浏览点云、视频与照片。</p>
                </div>
              </li>
            </ol>
          </section>

          <section id="guide-features" className="user-guide-section" aria-labelledby="guide-features-title">
            <h2 id="guide-features-title">功能说明</h2>
            <div className="user-guide-feature-grid">
              <div className="user-guide-feature">
                <h3>巡检任务</h3>
                <p>
                  选择场景与航线，设置计划执行时间后加入队列；再手动「开始执行」。请求已提交、UAV
                  已确认、执行中与已完成是不同阶段。当前预览对象不一定是正在执行的任务。计划时间会随任务下发，前端不会按该时间自动定时启动。
                </p>
                <p>
                  若无人机回报未找到航线／轨迹，可按提示确认「重新发送」：系统会补发航线与轨迹文件，并再次下发巡检任务（不是只补发航线即可结束）。
                </p>
              </div>
              <div className="user-guide-feature">
                <h3>创建航线</h3>
                <p>
                  编辑航点后先「优化航线」。出现「本次检测未发现碰撞风险，待确认」时仍需用户确认才会保存；该文案不等于保证实际飞行安全。若显示「资源库已保存，下发失败」，可使用「重新推送到无人机」，不要理解成全部失败或全部成功。
                </p>
              </div>
              <div className="user-guide-feature">
                <h3>扫描地图</h3>
                <p>
                  建图名称在开始流程中填写并校验，不是结束后才命名。可切换观察视角并监看点云／视频；返航与降落为飞行安全操作。网页不提供起飞或直接驾驶。
                </p>
              </div>
              <div className="user-guide-feature">
                <h3>地图与航线</h3>
                <p>浏览已同步的场景点云与航线资源，预览路径，并管理资源库中的地图与航线文件。同步场景会把 metadatas 文件夹拷到场景目录。场景里有 metadatas 时可点「优化」，程序读取该文件夹，结果写入 refined（点云、校验文件、vynor），再从设备控制台备份到无人机。创建航线和「优化航线」在场景有优化点云时只使用这份点云，没有时使用任务点云。仅有预览点云的场景不能创建航线。</p>
              </div>
              <div className="user-guide-feature">
                <h3>手动飞行</h3>
                <p>
                  实时监看点云与视频，并可提交返航／降落。「自由观察／跟随视角」只改变观察相机，不改变无人机飞行模式；本页不提供网页摇杆驾驶或飞行方向／速度微调。
                </p>
                <div className="user-guide-badge-row">
                  <UiStatusBadge tone="neutral">录制视频 · 暂未接入</UiStatusBadge>
                </div>
              </div>
              <div className="user-guide-feature">
                <h3>飞行日志</h3>
                <p>按时间查看指令下发、任务结果、状态变化与告警等事件，便于复盘与排查。</p>
              </div>
              <div className="user-guide-feature">
                <h3>巡检归档</h3>
                <p>浏览本机归档结果、本机存储目录中的媒体，或（有选中 UAV 时）当前无人机任务记录。</p>
              </div>
              <div className="user-guide-feature user-guide-feature--muted">
                <h3>返回机场</h3>
                <p>控制台入口当前标注为「暂未接入」，不可执行。需要返航时请使用建图／巡检／手动飞行页中已接入的「返航」。</p>
                <UiStatusBadge tone="neutral">暂未接入</UiStatusBadge>
              </div>
            </div>
          </section>

          <section id="guide-archive" className="user-guide-section" aria-labelledby="guide-archive-title">
            <h2 id="guide-archive-title">巡检归档</h2>
            <p>
              首页右上角「巡检归档」可直接进入，无需先选中某台无人机。来源切换标签与页面一致：
            </p>
            <ul className="user-guide-bullets">
              <li>
                <strong>本机归档</strong>：本机已同步／归档的巡检结果；可筛选场景并批量删除已选归档（删除前有确认）。
              </li>
              <li>
                <strong>本地文件</strong>：通过服务浏览本机存储目录中的点云、视频与图片，不是浏览器任意磁盘上传，也不是「本机归档」资源列表本身。
              </li>
              <li>
                <strong>当前无人机</strong>：仅在具备选中 UAV 上下文时出现，用于查看该机上的巡检任务记录。
              </li>
            </ul>
            <UiTextAlert open className="user-guide-callout user-guide-callout--warning">
              归档删除、首页设备移除、以及移除时勾选的业务索引清除是不同操作，请按各自确认文案理解范围。
            </UiTextAlert>
          </section>

          <section id="guide-tips" className="user-guide-section" aria-labelledby="guide-tips-title">
            <h2 id="guide-tips-title">注意事项</h2>
            <ul className="user-guide-bullets">
              <li>
                分别检查后端服务连接与 UAV 设备通信。首页「重试连接」针对服务；设备断开需在接入或控制台侧按提示处理。
              </li>
              <li>共享目录不可达与设备通信失败不是同一问题；场景同步依赖目录可达，任务下发依赖设备通信。</li>
              <li>巡检依赖场景与航线匹配：航线须绑定同一场景点云；执行前确认目标场景已按需同步。</li>
              <li>设置修改、连接失败、文件补发失败等以当前页面提示为准；不要忽略错误条直接重试其它危险操作。</li>
              <li>指令「已提交」或 ACK「已确认」只表示命令阶段推进，不等于返航／降落／任务动作已经完成。</li>
              <li>任务执行中请勿删除无人机；结束后再移出设备或清理业务数据。</li>
            </ul>
            <UiTextAlert open className="user-guide-callout user-guide-callout--danger">
              本指引不承诺飞行高度、速度或实际无碰撞等安全保证；现场飞行安全以机载系统与操作规程为准。
            </UiTextAlert>
          </section>
        </article>
      </div>
    </AppShell>
  )
}

export default UserGuidePage
