import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readConfig } from '@/offline/config.ts'
import { dropFakeCaches, fakeCaches } from '@/test/fake-caches.ts'
import { ALICE } from '@/test/settings-app.tsx'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { OfflineMailSettings } from './offline-mail-settings.tsx'

function serviceWorkers(): void {
  vi.stubGlobal('isSecureContext', true)
  const stubbed = {
    userAgent: 'jsdom',
    platform: 'Linux',
    maxTouchPoints: 0,
    serviceWorker: { controller: null },
    storage: { persist: vi.fn(() => Promise.resolve(true)), persisted: () => Promise.resolve(true), estimate: () => Promise.resolve({ usage: 12_000_000 }) },
  }
  vi.stubGlobal('navigator', stubbed)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('[]', { headers: { 'Content-Type': 'application/json' } }))))
}

beforeEach(() => {
  fakeCaches()
})

afterEach(() => {
  vi.unstubAllGlobals()
  dropFakeCaches()
})

describe('OfflineMailSettings', () => {
  it('says so where the browser cannot keep mail', () => {
    renderSignedIn(<OfflineMailSettings />, ALICE)
    expect(screen.getByText('This browser cannot keep mail for reading offline.')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('turns it on for the user, then off, deleting what was kept', async () => {
    serviceWorkers()
    renderSignedIn(<OfflineMailSettings />, ALICE)
    const keep = await screen.findByRole('switch', { name: 'Keep mail on this device' })
    await waitFor(() => {
      expect(keep).toBeEnabled()
    })
    await userEvent.click(keep)
    await waitFor(() => {
      expect(keep).toBeChecked()
    })
    expect((await readConfig())?.user).toBe('alice')
    expect(await screen.findByText('Not synced yet.')).toBeInTheDocument()
    expect(await screen.findByText('Mailroom takes about 12 MB on this device.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pick folders' })).toBeInTheDocument()
    await userEvent.click(keep)
    await waitFor(() => {
      expect(keep).not.toBeChecked()
    })
    expect(await readConfig()).toBeNull()
  })
})
