import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ALICE, renderSettings } from '@/test/settings-app.tsx'

/** Appearance's code, held back until the test lets it in: its page waits on it, as on a slow network. */
const appearanceCode = vi.hoisted(() => {
  let release = (): void => undefined
  const loaded = new Promise<void>((resolve) => {
    release = resolve
  })
  return { loaded, release }
})

vi.mock('@/settings/sections/appearance.tsx', async () => {
  await appearanceCode.loaded
  return { Appearance: () => <p>Appearance stub</p> }
})

function stubApi(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      if (path === '/api/v1/auth/me/time-zone') {
        return Promise.resolve(new Response(JSON.stringify({ ...ALICE, time_zone: 'Europe/Rome' }), { status: 200 }))
      }
      return Promise.resolve(new Response('{"detail":"Not Found"}', { status: 404 }))
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Settings focus', () => {
  it("moves focus to the title of the category arrived at, once its sections' code is in, also after leaving changes unsaved", async () => {
    stubApi()
    const router = renderSettings('/settings/general')
    const menu = await screen.findByRole('navigation', { name: 'Settings menu' })
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Home time zone' }), 'Europe/Rome')

    await userEvent.click(within(menu).getByRole('link', { name: 'Appearance' }))
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', {
        name: 'Leave without saving',
      }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/appearance')
    })
    appearanceCode.release()
    expect(await screen.findByText('Appearance stub')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Appearance', level: 2 })).toHaveFocus()
    })

    // Between two pages of different routes too.
    await userEvent.click(within(menu).getByRole('link', { name: 'Accounts' }))
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Accounts', level: 2 })).toHaveFocus()
    })
  })
})
