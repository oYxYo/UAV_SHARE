import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RecordedCameraVideo } from '../components/ui/RecordedCameraVideo'

describe('RecordedCameraVideo', () => {
  it('disables a camera that is not on disk and starts on the one that is', async () => {
    const user = userEvent.setup()
    const onCameraChange = vi.fn()
    render(
      <RecordedCameraVideo
        visibleSrc="/visible.mp4"
        infraredSrc="/infrared.mp4"
        visibleAvailable={false}
        infraredAvailable
        onCameraChange={onCameraChange}
      />,
    )

    const visible = screen.getByRole('button', { name: '可见光' })
    const infrared = screen.getByRole('button', { name: '红外' })
    expect(visible).toBeDisabled()
    expect(visible).toHaveAttribute('title', '没有可见光录像')
    expect(infrared).toBeEnabled()
    expect(infrared).toHaveAttribute('aria-pressed', 'true')
    expect(onCameraChange).toHaveBeenCalledWith('infrared')

    await user.click(visible)
    expect(infrared).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(document.querySelector('video')).toHaveAttribute('src', '/infrared.mp4')
  })

  it('keeps one video element and swaps its source when the camera changes', async () => {
    const user = userEvent.setup()
    render(
      <RecordedCameraVideo
        visibleSrc="/visible.mp4"
        infraredSrc="/infrared.mp4"
        visibleAvailable
        infraredAvailable
      />,
    )

    expect(screen.getByRole('button', { name: '可见光' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '红外' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '可见光' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(document.querySelector('video')).toHaveAttribute('src', '/visible.mp4')

    await user.click(screen.getByRole('button', { name: '红外' }))
    expect(screen.getByRole('button', { name: '红外' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(document.querySelector('video')).toHaveAttribute('src', '/infrared.mp4')
  })
})
