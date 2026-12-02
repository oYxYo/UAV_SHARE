import { beforeEach, describe, expect, it, vi } from 'vitest'

const messageError = vi.fn()

vi.mock('antd', () => ({
  message: {
    error: (...args: unknown[]) => messageError(...args),
  },
}))

describe('apiFetch global error handling', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    messageError.mockReset()
  })

  it('shows normalized prompt for 401 / 409 / 500+', async () => {
    const { apiFetch } = await import('../api/http')

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 409 }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))

    await apiFetch('/x')
    await apiFetch('/y')
    await apiFetch('/z')

    expect(messageError).toHaveBeenCalledWith('鉴权失败（401），请检查登录状态或 AUTH_TOKEN。')
    expect(messageError).toHaveBeenCalledWith('操作冲突（409），请刷新状态后重试。')
    expect(messageError).toHaveBeenCalledWith('服务异常（500+），请稍后重试或联系管理员。')
  })

  it('throttles repeated prompts within cooldown window', async () => {
    const { apiFetch } = await import('../api/http')
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))

    await apiFetch('/a')
    await apiFetch('/b')
    expect(messageError).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(3001)
    fetchSpy.mockResolvedValueOnce(
      new Response('{}', { status: 500 }),
    )
    await apiFetch('/c')
    expect(messageError).toHaveBeenCalledTimes(2)
  })
})
