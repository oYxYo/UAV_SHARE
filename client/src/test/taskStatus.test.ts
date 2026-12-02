import { describe, expect, it } from 'vitest'
import {
  isBusyTaskStatus,
  parseTaskStatus,
  taskStatusFromResultProcess,
} from '../types/taskStatus'

describe('task status protocol', () => {
  it('accepts only canonical task statuses', () => {
    expect(parseTaskStatus('active')).toBe('active')
    expect(parseTaskStatus('succeeded')).toBe('succeeded')
    expect(parseTaskStatus('queued')).toBeNull()
    expect(parseTaskStatus('running')).toBeNull()
    expect(parseTaskStatus('completed')).toBeNull()
    expect(parseTaskStatus('finished')).toBeNull()
  })

  it('maps result processes to unified terminal statuses', () => {
    expect(taskStatusFromResultProcess('success')).toBe('succeeded')
    expect(taskStatusFromResultProcess('failed')).toBe('failed')
    expect(taskStatusFromResultProcess('cancelled')).toBe('cancelled')
    expect(taskStatusFromResultProcess('unknown')).toBeNull()
  })

  it('treats only in-flight statuses as busy', () => {
    expect(isBusyTaskStatus('sent')).toBe(true)
    expect(isBusyTaskStatus('acknowledged')).toBe(true)
    expect(isBusyTaskStatus('active')).toBe(true)
    expect(isBusyTaskStatus('ending')).toBe(true)
    expect(isBusyTaskStatus('succeeded')).toBe(false)
  })
})
