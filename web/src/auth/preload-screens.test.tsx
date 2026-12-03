import { renderHook } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ALL_FEATURES, type Feature } from '@/api/auth.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { type FakeState, HOME, stubFiltersApi, WORK } from '@/test/fake-filters-api.ts'

import {
  prefetchScreenData,
  preloadScreens,
  preloadTasks,
  forgetPreloaded,
  SETTLE_MS,
  usePreloadScreens,
  type PreloadTask,
} from './preload-screens.ts'

// The screens' modules, standing in for the real ones: which the preload imported.
const imported = vi.hoisted(() => vi.fn<(name: string) => void>())
vi.mock('@/mail/mail-screen.tsx', () => (imported('mail'), {}))
vi.mock('@/filters/filters-screen.tsx', () => (imported('filters'), {}))
vi.mock('@/filters/rule-set-screen.tsx', () => (imported('rule-set'), {}))
vi.mock('@/filters/draft-screen.tsx', () => (imported('filter-draft'), {}))
vi.mock('@/activity/activity-screen.tsx', () => (imported('activity'), {}))
vi.mock('@/settings/sections/general.tsx', () => (imported('settings:general'), {}))
vi.mock('@/settings/sections/appearance.tsx', () => (imported('settings:appearance'), {}))
vi.mock('@/settings/sections/reading.tsx', () => (imported('settings:reading'), {}))
vi.mock('@/settings/sections/writing.tsx', () => (imported('settings:writing'), {}))
vi.mock('@/settings/sections/notifications.tsx', () => (imported('settings:notifications'), {}))
vi.mock('@/settings/sections/accounts.tsx', () => (imported('settings:accounts'), {}))
vi.mock('@/settings/sections/security.tsx', () => (imported('settings:security'), {}))
vi.mock('@/settings/sections/apps.tsx', () => (imported('settings:apps'), {}))
vi.mock('@/settings/sections/instance.tsx', () => (imported('settings:instance'), {}))

const STATE: FakeState = {
  accounts: [
    { id: WORK, run_filters: true },
    { id: HOME, run_filters: false },
  ],
  folders: [['INBOX']],
  ruleSets: [],
  filters: [],
  runs: [],
  messages: [],
}

/** The filters API, and the Home summary; every request it was sent. */
function stubApi(): () => string[] {
  const filtersApi = stubFiltersApi(STATE)
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    url === '/api/v1/home'
      ? Promise.resolve(Response.json({ mail: null, filters: null }))
      : (filtersApi(url, init) as Promise<Response>),
  )
  vi.stubGlobal('fetch', fetchMock)
  return () => fetchMock.mock.calls.map(([url]) => url)
}

const names = (features: Iterable<Feature>, isAdmin = false): string[] =>
  preloadTasks(createQueryClient(), new Set(features), isAdmin).map((task) => task.name)

/** Idle callbacks run on the next (fake) timer tick. */
function stubIdle(): void {
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0))
  vi.stubGlobal('cancelIdleCallback', (handle: ReturnType<typeof setTimeout>) => {
    clearTimeout(handle)
  })
}

/** Idle callbacks held until `next` runs the one waiting. */
function holdIdle(): { waiting: () => number; next: () => Promise<void> } {
  const held: (() => void)[] = []
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
    held.push(callback)
  })
  vi.stubGlobal('cancelIdleCallback', () => undefined)
  return {
    waiting: () => held.length,
    next: async () => {
      held.shift()?.()
      await vi.advanceTimersByTimeAsync(0)
    },
  }
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

function setConnection(connection: { saveData?: boolean; effectiveType?: string } | undefined): void {
  Object.defineProperty(navigator, 'connection', { configurable: true, get: () => connection })
}

function task(name: string, run: () => Promise<unknown> = () => Promise.resolve()): PreloadTask & { run: ReturnType<typeof vi.fn> } {
  return { name, run: vi.fn(run) }
}

beforeEach(() => {
  vi.useFakeTimers()
  stubIdle()
  setVisibility('visible')
  setConnection(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  imported.mockClear()
  forgetPreloaded()
})

describe('preloadTasks', () => {
  it('offers the cold screens of the features on, then their data', () => {
    expect(names(ALL_FEATURES)).toEqual([
      'mail',
      'filters',
      'rule-set',
      'filter-draft',
      'activity',
      'settings:general',
      'settings:appearance',
      'settings:reading',
      'settings:writing',
      'settings:notifications',
      'settings:accounts',
      'settings:security',
      'settings:apps',
      'data',
    ])
  })

  it('leaves out the screens of features off, and the instance settings but to an admin', () => {
    expect(names(['filters'])).toEqual([
      'filters',
      'rule-set',
      'filter-draft',
      'activity',
      'settings:general',
      'settings:appearance',
      'settings:accounts',
      'settings:security',
      'settings:apps',
      'data',
    ])
    expect(names([])).toEqual(['settings:general', 'settings:appearance', 'settings:accounts', 'settings:security', 'data'])
    expect(names([], true)).toContain('settings:instance')
  })
})

describe('preloadScreens', () => {
  it('waits for the screen to settle and the page to be idle, then runs the tasks in turn', async () => {
    const idle = holdIdle()
    const first = task('first')
    const second = task('second')
    void preloadScreens([first, second], createQueryClient(), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1)
    expect(idle.waiting()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(idle.waiting()).toBe(1)
    expect(first.run).not.toHaveBeenCalled()
    await idle.next()
    expect(first.run).toHaveBeenCalledOnce()
    expect(second.run).not.toHaveBeenCalled()
    await idle.next()
    expect(second.run).toHaveBeenCalledOnce()
  })

  it('waits while the screen still reads', async () => {
    const first = task('first')
    const queryClient = createQueryClient()
    let answer = (): void => undefined
    void queryClient.query({
      queryKey: ['slow'],
      queryFn: () =>
        new Promise<null>((resolve) => {
          answer = () => {
            resolve(null)
          }
        }),
    })
    void preloadScreens([first], queryClient, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 2)
    expect(first.run).not.toHaveBeenCalled()
    answer()
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 1)
    expect(first.run).toHaveBeenCalledOnce()
  })

  it('waits for the tab to be shown', async () => {
    setVisibility('hidden')
    const first = task('first')
    void preloadScreens([first], createQueryClient(), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 10)
    expect(first.run).not.toHaveBeenCalled()
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1)
    expect(first.run).toHaveBeenCalledOnce()
  })

  it.each([{ saveData: true }, { effectiveType: '2g' }, { effectiveType: 'slow-2g' }])('runs nothing on %o', async (connection) => {
    setConnection(connection)
    const first = task('first')
    void preloadScreens([first], createQueryClient(), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 10)
    expect(first.run).not.toHaveBeenCalled()
  })

  it('skips a task that fails, and stops when aborted', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    const idle = holdIdle()
    const failing = task('failing', () => Promise.reject(new Error('offline')))
    const next = task('next')
    const last = task('last')
    const controller = new AbortController()
    void preloadScreens([failing, next, last], createQueryClient(), controller.signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    await idle.next()
    expect(failing.run).toHaveBeenCalledOnce()
    await idle.next()
    expect(next.run).toHaveBeenCalledOnce()
    controller.abort()
    await idle.next()
    expect(last.run).not.toHaveBeenCalled()
  })
})

describe('prefetchScreenData', () => {
  it('reads only what the app keeps itself, never what logs in to a mail server', async () => {
    const sent = stubApi()
    await prefetchScreenData(createQueryClient(), ALL_FEATURES)
    expect(new Set(sent())).toEqual(
      new Set([
        '/api/v1/home',
        '/api/v1/accounts',
        '/api/v1/mail/muted',
        `/api/v1/accounts/${String(WORK)}/rule-sets`,
        `/api/v1/accounts/${String(HOME)}/rule-sets`,
        '/api/v1/accounts/all/rule-sets',
      ]),
    )
  })

  it('reads no rule sets or mutes without filters, and nothing still fresh', async () => {
    const sent = stubApi()
    const queryClient = createQueryClient()
    await prefetchScreenData(queryClient, new Set(['mail']))
    expect(sent()).toEqual(['/api/v1/home', '/api/v1/accounts'])
    await prefetchScreenData(queryClient, new Set(['mail']))
    expect(sent()).toHaveLength(2)
  })
})

describe('what the preload read', () => {
  it('is kept past the five minutes an unused query is kept by default', async () => {
    stubApi()
    const queryClient = createQueryClient()
    await prefetchScreenData(queryClient, ALL_FEATURES)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(queryClient.getQueryData(['home'])).toBeDefined()
    expect(queryClient.getQueryData(['mutedThreads'])).toBeDefined()
    expect(queryClient.getQueryData(['ruleSets', 'all'])).toBeDefined()
  })
})

describe('usePreloadScreens', () => {
  it('cancels the idle callback it waits on once aborted', async () => {
    const cancel = vi.fn()
    vi.stubGlobal('requestIdleCallback', () => 42)
    vi.stubGlobal('cancelIdleCallback', cancel)
    const controller = new AbortController()
    void preloadScreens([task('first')], createQueryClient(), controller.signal)
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    controller.abort()
    expect(cancel).toHaveBeenCalledWith(42)
  })

  it('imports the offered screens once per user, and their data', async () => {
    const sent = stubApi()
    const queryClient = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const features = new Set<Feature>(['filters'])
    const { unmount } = renderHook(() => {
      usePreloadScreens(features, false, 'alice')
    }, { wrapper })
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    await vi.waitFor(() => {
      expect(sent()).toContain('/api/v1/accounts/all/rule-sets')
    }, { timeout: 5_000 })
    expect(new Set(imported.mock.calls.map(([name]) => name))).toEqual(
      new Set(['filters', 'rule-set', 'filter-draft', 'activity', 'settings:general', 'settings:appearance', 'settings:accounts', 'settings:security', 'settings:apps']),
    )
    unmount()
    const requests = sent().length
    renderHook(() => {
      usePreloadScreens(features, false, 'alice')
    }, { wrapper })
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 10)
    expect(sent()).toHaveLength(requests)
  })

  it('does nothing on data saver', async () => {
    setConnection({ saveData: true })
    const sent = stubApi()
    renderHook(() => {
      usePreloadScreens(ALL_FEATURES, false, 'alice')
    }, {
      wrapper: ({ children }) => <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>,
    })
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 10)
    expect(sent()).toEqual([])
    expect(imported).not.toHaveBeenCalled()
  })
})
