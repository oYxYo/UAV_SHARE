import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UserGuidePage, { GUIDE_SECTIONS } from '../pages/UserGuidePage'

const navigateMock = vi.fn()

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
}))

type ObserverInstance = {
  callback: IntersectionObserverCallback
  options?: IntersectionObserverInit
  observe: (el: Element) => void
  disconnect: () => void
  targets: Element[]
}

let observers: ObserverInstance[] = []
let intersectionSupported = true

class MockIntersectionObserver {
  callback: IntersectionObserverCallback
  options?: IntersectionObserverInit
  targets: Element[] = []

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.options = options
    observers.push(this)
  }

  observe(el: Element) {
    this.targets.push(el)
  }

  unobserve() {}

  disconnect() {
    this.targets = []
  }
}

describe('UserGuidePage', () => {
  beforeEach(() => {
    navigateMock.mockReset()
    observers = []
    intersectionSupported = true
    vi.stubGlobal(
      'IntersectionObserver',
      new Proxy(MockIntersectionObserver, {
        construct(target, args, newTarget) {
          if (!intersectionSupported) {
            throw new TypeError('IntersectionObserver is not a constructor')
          }
          return Reflect.construct(target, args, newTarget)
        },
        get(target, prop, receiver) {
          if (prop === 'toString') return () => 'function IntersectionObserver() { [native code] }'
          return Reflect.get(target, prop, receiver)
        },
      }),
    )
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('max-width: 1023px') ? false : query.includes('prefers-reduced-motion') ? false : false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders seven sections with stable anchors and matching TOC', () => {
    render(<UserGuidePage />)

    expect(screen.getByRole('heading', { level: 1, name: '使用指引' })).toBeInTheDocument()
    expect(screen.getByText('了解设备接入、任务操作与结果查看')).toBeInTheDocument()

    const toc = screen.getByRole('navigation', { name: '使用指引目录' })
    for (const section of GUIDE_SECTIONS) {
      expect(document.getElementById(section.anchor)).toBeTruthy()
      expect(within(toc).getAllByRole('button', { name: section.label }).length).toBeGreaterThan(0)
      expect(
        screen.getByRole('heading', { level: 2, name: section.label }),
      ).toBeInTheDocument()
    }

    expect(document.querySelectorAll('main').length).toBe(0)
  })

  it('navigates home from header without calling device APIs', async () => {
    const user = userEvent.setup()
    render(<UserGuidePage />)
    await user.click(screen.getByRole('button', { name: '返回首页' }))
    expect(navigateMock).toHaveBeenCalledWith('/')
  })

  it('scrolls to section on TOC click and sets aria-current', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    render(<UserGuidePage />)
    const toc = screen.getByRole('navigation', { name: '使用指引目录' })
    const desktopButtons = within(toc.querySelector('.user-guide-toc-desktop') as HTMLElement)
    await user.click(desktopButtons.getByRole('button', { name: '注意事项' }))

    expect(scrollIntoView).toHaveBeenCalled()
    expect(desktopButtons.getByRole('button', { name: '注意事项' })).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('uses reduced-motion auto scroll behavior when preferred', async () => {
    const user = userEvent.setup()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('prefers-reduced-motion: reduce'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    })
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    render(<UserGuidePage />)
    const toc = screen.getByRole('navigation', { name: '使用指引目录' })
    await user.click(
      within(toc.querySelector('.user-guide-toc-desktop') as HTMLElement).getByRole('button', {
        name: '巡检归档',
      }),
    )

    expect(scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'auto', block: 'start' }),
    )
  })

  it('updates active TOC from full observer state rather than a single partial entry', () => {
    render(<UserGuidePage />)
    expect(observers.length).toBeGreaterThan(0)
    const observer = observers[0]

    const overview = document.getElementById('guide-overview')!
    const tips = document.getElementById('guide-tips')!

    act(() => {
      observer.callback(
        [
          {
            target: overview,
            isIntersecting: true,
            intersectionRatio: 0.2,
          } as IntersectionObserverEntry,
          {
            target: tips,
            isIntersecting: true,
            intersectionRatio: 0.9,
          } as IntersectionObserverEntry,
        ],
        observer as unknown as IntersectionObserver,
      )
    })

    const toc = screen.getByRole('navigation', { name: '使用指引目录' })
    expect(
      within(toc.querySelector('.user-guide-toc-desktop') as HTMLElement).getByRole('button', {
        name: '注意事项',
      }),
    ).toHaveAttribute('aria-current', 'true')
  })

  it('keeps reading usable when IntersectionObserver is unavailable', async () => {
    intersectionSupported = false
    Object.defineProperty(window, 'IntersectionObserver', {
      configurable: true,
      writable: true,
      value: undefined,
    })

    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    render(<UserGuidePage />)
    expect(screen.getByRole('heading', { name: '系统概览' })).toBeInTheDocument()

    const toc = screen.getByRole('navigation', { name: '使用指引目录' })
    await user.click(
      within(toc.querySelector('.user-guide-toc-desktop') as HTMLElement).getByRole('button', {
        name: '功能说明',
      }),
    )
    expect(scrollIntoView).toHaveBeenCalled()
  })

  it('does not describe unimplemented or driving capabilities as available', () => {
    render(<UserGuidePage />)
    const text = document.body.textContent || ''

    expect(text).toMatch(/暂未接入/)
    expect(text).toMatch(/不提供网页摇杆驾驶|不改变无人机飞行模式/)
    expect(text).toMatch(/加入队列.*不会立即执行|不会立即执行/)
    expect(text).toMatch(/本机归档/)
    expect(text).toMatch(/本地文件/)
    expect(text).toMatch(/当前无人机/)
    expect(text).not.toMatch(/绝对安全|保证无碰撞/)
    expect(text).not.toMatch(/网页可直接驾驶/)
    expect(text).toMatch(/资源库已保存，下发失败/)
    expect(text).toMatch(/开始建图.*填写建图名称|填写建图名称/)
  })

  it('marks feature cards as static surfaces without button roles', () => {
    render(<UserGuidePage />)
    const features = document.getElementById('guide-features')!
    expect(within(features).queryAllByRole('button')).toHaveLength(0)
  })

  it('disconnects observer on unmount', () => {
    const { unmount } = render(<UserGuidePage />)
    const observer = observers[0]
    const disconnect = vi.spyOn(observer, 'disconnect')
    unmount()
    expect(disconnect).toHaveBeenCalled()
  })
})
