import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { requestAnswered, requestFailed, resetConnection } from '@/lib/connection.ts'

import { AppStatus } from './app-status.tsx'

afterEach(() => {
  resetConnection()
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
})
