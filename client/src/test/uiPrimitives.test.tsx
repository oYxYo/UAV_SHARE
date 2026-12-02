import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  UiBatteryBadge,
  UiCanvasToolbar,
  UiEmptyState,
  UiMetricCard,
  UiModal,
  UiPageHeader,
  UiPanel,
  UiSegmentedControl,
  UiStatusBadge,
  uavBatteryTone,
} from '../components/ui'

describe('design system ui primitives', () => {
  it('renders page header title, description, and actions', () => {
    render(
      <UiPageHeader title="巡检归档" description="数据优先" actions={<button type="button">返回</button>}>
        <span>extra</span>
      </UiPageHeader>,
    )
    expect(screen.getByRole('heading', { name: '巡检归档' })).toBeInTheDocument()
    expect(screen.getByText('数据优先')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回' })).toBeInTheDocument()
    expect(screen.getByText('extra')).toBeInTheDocument()
  })

  it('switches segmented control selection', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <UiSegmentedControl
        aria-label="来源"
        value="archive"
        onChange={onChange}
        options={[
          { value: 'archive', label: '本机归档' },
          { value: 'local', label: '本地文件' },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: '本地文件' }))
    expect(onChange).toHaveBeenCalledWith('local')
  })

  it('shows status badge text with tone class', () => {
    const { container } = render(<UiStatusBadge tone="running">执行中</UiStatusBadge>)
    expect(screen.getByText('执行中')).toBeInTheDocument()
    expect(container.querySelector('.ui-status-badge--running')).toBeTruthy()
    expect(container.querySelector('.ui-status-badge__dot')).toBeTruthy()
  })

  it('maps battery badge tone by threshold and formats label', () => {
    expect(uavBatteryTone(null)).toBe('neutral')
    expect(uavBatteryTone(19.9)).toBe('warning')
    expect(uavBatteryTone(20)).toBe('success')

    const { container, rerender } = render(<UiBatteryBadge battery={100} />)
    expect(screen.getByText('电量 100.0%')).toBeInTheDocument()
    expect(container.querySelector('.ui-status-badge--success')).toBeTruthy()

    rerender(<UiBatteryBadge battery={10} />)
    expect(screen.getByText('电量 10.0%')).toBeInTheDocument()
    expect(container.querySelector('.ui-status-badge--warning')).toBeTruthy()

    rerender(<UiBatteryBadge battery={undefined} />)
    expect(screen.getByText('电量 --')).toBeInTheDocument()
    expect(container.querySelector('.ui-status-badge--neutral')).toBeTruthy()
  })

  it('renders empty state guidance', () => {
    render(
      <UiEmptyState title="暂无本机归档" description="完成巡检并同步后会出现在这里。" />,
    )
    expect(screen.getByText('暂无本机归档')).toBeInTheDocument()
    expect(screen.getByText('完成巡检并同步后会出现在这里。')).toBeInTheDocument()
  })

  it('renders metric card value', () => {
    render(<UiMetricCard label="任务数" value={12} hint="当前场景" />)
    expect(screen.getByText('任务数')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('当前场景')).toBeInTheDocument()
  })

  it('renders panel title and meta without extra business logic', () => {
    render(
      <UiPanel title="照片" meta="3 张">
        <div>body</div>
      </UiPanel>,
    )
    expect(screen.getByRole('heading', { name: '照片' })).toBeInTheDocument()
    expect(screen.getByText('3 张')).toBeInTheDocument()
    expect(screen.getByText('body')).toBeInTheDocument()
  })

  it('renders canvas toolbar leading and actions', () => {
    render(
      <UiCanvasToolbar aria-label="画布工具" leading={<span>场景 A</span>}>
        <button type="button">清空画布</button>
      </UiCanvasToolbar>,
    )
    expect(screen.getByRole('toolbar', { name: '画布工具' })).toBeInTheDocument()
    expect(screen.getByText('场景 A')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清空画布' })).toBeInTheDocument()
  })

  it('closes from backdrop click but not from Escape or panel click', async () => {
    const user = userEvent.setup()
    const onBackdropClick = vi.fn()
    const { rerender } = render(
      <UiModal
        open
        backdropClassName="ui-v2 test-modal-backdrop"
        panelClassName="test-modal-panel"
        role="dialog"
        ariaModal
        aria-label="测试弹窗"
        onBackdropClick={onBackdropClick}
      >
        <button type="button">确认删除</button>
      </UiModal>,
    )
    expect(screen.getByRole('dialog', { name: '测试弹窗' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(onBackdropClick).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '确认删除' }))
    expect(onBackdropClick).not.toHaveBeenCalled()
    const backdrop = screen.getByRole('dialog', { name: '测试弹窗' })
    fireEvent.mouseDown(backdrop)
    expect(onBackdropClick).toHaveBeenCalledTimes(1)
    rerender(
      <UiModal open={false} backdropClassName="ui-v2" panelClassName="panel">
        hidden
      </UiModal>,
    )
    expect(screen.queryByText('hidden')).toBeNull()
  })
})
