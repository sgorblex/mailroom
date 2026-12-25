import { act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/lib/query-client.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

import { DeviceZoneSync, SAY_EVERY_MS } from './device-zone-sync.ts'

const PATH = '/api/v1/auth/me/device-time-zone'
const ALICE = { username: 'alice', is_admin: false, time_zone: 'Europe/Rome', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

let visibility: DocumentVisibilityState
let kept: string | null
let status: number

/** An API whose session has the zone `kept`, answering `status`; the zones it was told. */
function stubApi(): () => string[] {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"No"}', { status }))
    }
    const { time_zone } = JSON.parse(init?.body as string) as { time_zone: string }
    const changed = time_zone !== kept
    kept = time_zone
    return Promise.resolve(new Response(JSON.stringify({ changed }), { status }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return () =>
    fetchMock.mock.calls
      .filter(([path]) => path === PATH)
      .map(([, init]) => (JSON.parse(init?.body as string) as { time_zone: string }).time_zone)
}

function comeBack(event: 'focus' | 'visibilitychange' = 'focus'): void {
  act(() => {
    if (event === 'focus') {
      window.dispatchEvent(new Event('focus'))
    } else {
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
}

beforeEach(() => {
  visibility = 'visible'
  kept = null
  status = 200
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DeviceZoneSync', () => {
  it('says the zone, and the new one with what is shown read again when it changes', async () => {
    inTimeZone('Europe/Rome')
    kept = 'Europe/Rome'
    const said = stubApi()
    const queryClient = createQueryClient()
    const readAgain = vi.spyOn(queryClient, 'invalidateQueries')
    renderSignedIn(<DeviceZoneSync />, ALICE, undefined, queryClient)
    await waitFor(() => {
      expect(said()).toEqual(['Europe/Rome'])
    })
    comeBack()
    expect(said()).toHaveLength(1)
    expect(readAgain).not.toHaveBeenCalled()

    inTimeZone('Asia/Bangkok')
    comeBack()
    await waitFor(() => {
      expect(readAgain).toHaveBeenCalledOnce()
    })
    expect(said()).toEqual(['Europe/Rome', 'Asia/Bangkok'])
  })

  it('says it again when the user comes back after a while, not while hidden', async () => {
    inTimeZone('Europe/Rome')
    const said = stubApi()
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_000)
    renderSignedIn(<DeviceZoneSync />, ALICE)
    await waitFor(() => {
      expect(kept).toBe('Europe/Rome')
    })
    now.mockReturnValue(1_000 + SAY_EVERY_MS)
    visibility = 'hidden'
    comeBack('visibilitychange')
    expect(said()).toHaveLength(1)
    visibility = 'visible'
    comeBack('visibilitychange')
    expect(said()).toHaveLength(2)
  })

  it('says it again after a failure', async () => {
    inTimeZone('Europe/Rome')
    status = 500
    const said = stubApi()
    renderSignedIn(<DeviceZoneSync />, ALICE)
    expect(said()).toHaveLength(1)
    status = 200
    await waitFor(() => {
      comeBack()
      expect(kept).toBe('Europe/Rome')
    })
  })
})
