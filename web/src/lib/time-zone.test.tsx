import { act, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { inTimeZone } from '@/test/time-zone.ts'

import { useTimeZone } from './time-zone.ts'

function Zone(): ReactElement {
  return <p>{useTimeZone()}</p>
}

afterEach(() => {
  vi.restoreAllMocks()
})

it("follows the device's zone when it changes while the app is open", () => {
  inTimeZone('Europe/Rome')
  render(<Zone />)
  expect(screen.getByText('Europe/Rome')).toBeInTheDocument()

  inTimeZone('Asia/Bangkok')
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(screen.getByText('Asia/Bangkok')).toBeInTheDocument()
})
