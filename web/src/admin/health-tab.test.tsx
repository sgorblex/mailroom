import { act, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { ALICE, loadSettingsCode } from '@/test/settings-app.tsx'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { HealthTab, REFRESH_MS } from './health-tab.tsx'

await loadSettingsCode()

const WELL = {
  checked_at: '2026-12-11T17:00:00Z',
  problems: [],
  worker: { needed: true, running: true, last_finished_at: '2026-12-11T16:59:00Z' },
  queue: { waiting: 0, waiting_since: null, running: 1, failed: [] },
  sends: { count: 2, late: 0 },
  snoozes: { count: 1, late: 0 },
  accounts: [],
  database: { size_bytes: 52_000_000, connections: 12, max_connections: 100 },
}

const POORLY = {
  ...WELL,
  problems: ['worker_stopped', 'jobs_failed', 'accounts_failing'],
  worker: { needed: true, running: false, last_finished_at: null },
  queue: { waiting: 3, waiting_since: '2026-12-11T16:40:00Z', running: 0, failed: [{ task: 'send_push', count: 2 }] },
  accounts: [
    { username: 'bob', name: null, reason: 'password_missing', last_synced_at: null },
    { username: 'bob', name: 'Work', reason: 'mystery', last_synced_at: '2026-12-11T15:00:00Z' },
  ],
}

function stubApi(...answers: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]))))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const part = (name: string): HTMLElement => screen.getByRole('region', { name })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the Health tab', () => {
  it('says all is well, and what it found, passing axe', async () => {
    stubApi(WELL)
    renderSignedIn(<HealthTab />, { ...ALICE, is_admin: true })
    expect(await screen.findByText('All is well.')).toBeInTheDocument()
    expect(within(part('Worker')).getByText('Running.')).toBeInTheDocument()
    expect(within(part('Queue')).getByText('No job failed in the last 24 hours.')).toBeInTheDocument()
    expect(within(part('Waiting for their time')).getByText('2 held sends, 0 late.')).toBeInTheDocument()
    expect(within(part('Accounts')).getByText('No account is failing.')).toBeInTheDocument()
    expect(within(part('Database')).getByText('Connections in use on its server: 12 of 100.')).toBeInTheDocument()
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('counts what needs attention and marks each part of it', async () => {
    stubApi(POORLY)
    renderSignedIn(<HealthTab />, { ...ALICE, is_admin: true })
    expect(await screen.findByText('3 things need attention.')).toBeInTheDocument()
    for (const name of ['Worker', 'Queue', 'Accounts']) {
      expect(within(part(name)).getByText('Needs attention')).toBeInTheDocument()
    }
    expect(within(part('Database')).queryByText('Needs attention')).not.toBeInTheDocument()
    expect(within(part('Queue')).getByText('send_push')).toBeInTheDocument()
    const accounts = within(part('Accounts'))
    expect(accounts.getByText('unnamed account')).toBeInTheDocument()
    expect(accounts.getByText(/Needs its password, or its sign-in, again · last synced never/)).toBeInTheDocument()
    expect(accounts.getByText(/Fails: mystery/)).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('reads itself again while shown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const fetchMock = stubApi(WELL, POORLY)
    renderSignedIn(<HealthTab />, { ...ALICE, is_admin: true })
    expect(await screen.findByText('All is well.')).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS)
    })
    expect(await screen.findByText('3 things need attention.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
