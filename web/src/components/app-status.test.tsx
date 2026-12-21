import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { requestAnswered, requestFailed, resetConnection } from '@/lib/connection.ts'
import { writeConfig } from '@/offline/config.ts'
import { dropFakeCaches, fakeCaches } from '@/test/fake-caches.ts'

import { AppStatus } from './app-status.tsx'

afterEach(() => {
  resetConnection()
  dropFakeCaches()
})

describe('AppStatus', () => {
  it('shows nothing while Mailroom is reached', () => {
    render(<AppStatus />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says Offline once a request goes nowhere, until one is answered', () => {
    render(<AppStatus />)
    act(() => {
      requestFailed(new TypeError('Failed to fetch'))
    })
    expect(screen.getByRole('status')).toHaveTextContent('Offline')
    expect(document.documentElement.style.getPropertyValue('--app-status')).toMatch(/^\d+px$/)
    act(() => {
      requestAnswered()
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('takes an abort for no failure', () => {
    render(<AppStatus />)
    act(() => {
      requestFailed(new DOMException('stopped', 'AbortError'))
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says when the mail kept on this device was last synced', async () => {
    fakeCaches()
    await writeConfig({ user: 'ada', folders: {}, since: 0, seenAt: 0, syncedAt: Date.parse('2026-12-18T09:30:00Z') })
    render(<AppStatus />)
    act(() => {
      requestFailed(new TypeError('Failed to fetch'))
    })
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/^Offline\. Mail on this device as of .*2026.*\.$/)
    })
  })
})
