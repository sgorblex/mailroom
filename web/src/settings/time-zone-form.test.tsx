import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSignedIn } from '@/test/signed-in.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

import { TimeZoneForm } from './time-zone-form.tsx'

const ZONE_PATH = '/api/v1/auth/me/time-zone'

function stubApi(status: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"Unknown time zone"}', { status }))
    }
    const { time_zone } = JSON.parse(init?.body as string) as { time_zone: string }
    const user = { username: 'alice', is_admin: false, time_zone, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
    return Promise.resolve(new Response(JSON.stringify(user), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TimeZoneForm', () => {
  it('starts from the saved zone and saves the one picked', async () => {
    const fetchMock = stubApi(200)
    renderSignedIn(<TimeZoneForm />, { username: 'alice', is_admin: false, time_zone: 'Europe/Rome', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 })
    const picker = screen.getByRole('combobox', { name: 'Home time zone' })
    expect(picker).toHaveValue('Europe/Rome')
    expect(picker).toHaveAccessibleDescription(
      expect.stringMatching(/^What runs without you follows this time zone: .* Default: the time zone of the browser you first signed in with \(UTC until then\)$/),
    )
    expect(screen.getByRole('option', { name: 'America/New York' })).toHaveValue('America/New_York')

    await userEvent.selectOptions(picker, 'Asia/Tokyo')
    await userEvent.click(screen.getByRole('button', { name: 'Save home time zone' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Home time zone saved.')
    expect(fetchMock).toHaveBeenCalledWith(
      ZONE_PATH,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ time_zone: 'Asia/Tokyo' }) }),
    )
  })

  it("starts from the browser's zone when none is saved", () => {
    stubApi(200)
    renderSignedIn(<TimeZoneForm />, { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 })
    expect(screen.getByRole('combobox', { name: 'Home time zone' })).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it("makes the device's zone the home one where they differ", async () => {
    const fetchMock = stubApi(200)
    inTimeZone('Asia/Bangkok')
    renderSignedIn(<TimeZoneForm />, { username: 'alice', is_admin: false, time_zone: 'Europe/Rome', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 })
    expect(screen.getByText(/This device is in Asia\/Bangkok\./)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Make Asia/Bangkok my home time zone' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Home time zone saved.')
    expect(screen.getByRole('combobox', { name: 'Home time zone' })).toHaveValue('Asia/Bangkok')
    expect(screen.getByRole('combobox', { name: 'Home time zone' })).toHaveFocus()
    expect(fetchMock).toHaveBeenCalledWith(ZONE_PATH, expect.objectContaining({ body: JSON.stringify({ time_zone: 'Asia/Bangkok' }) }))
  })

  it('says when the zone could not be saved', async () => {
    stubApi(500)
    renderSignedIn(<TimeZoneForm />, { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 })
    await userEvent.click(screen.getByRole('button', { name: 'Save home time zone' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
