import { useEffect } from 'react'
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'

import { listAccounts, type Account } from '@/api/accounts.ts'
import { ALL_ACCOUNTS, type RuleSetAccount } from '@/api/filters.ts'
import type { Feature } from '@/api/auth.ts'
import { WRITES_MAIL } from '@/auth/feature-route.tsx'
import { mutedQuery, ruleSetsQuery } from '@/filters/queries.ts'
import { homeQuery } from '@/home/home-query.ts'
import { ACCOUNTS_KEY } from '@/mail/queries.ts'
import { CATEGORY_CODE, offeredCategories } from '@/settings/registry.ts'

/** One thing the preload fetches: a screen's code, or the screens' data. */
export interface PreloadTask {
  name: string
  run: () => Promise<unknown>
}

/** How long the screen just opened has to load its own code and data before the preload starts. */
export const SETTLE_MS = 2_000
/** The longest an idle callback is waited for, so a busy page still gets there. */
const IDLE_TIMEOUT_MS = 5_000
/** Waits for the screen's own reads to finish, at most this many times `SETTLE_MS`. */
const MAX_SETTLE_ROUNDS = 5

interface NetworkInformation {
  saveData?: boolean
  effectiveType?: string
}

/** Whether the browser asks to save data, or the connection is 2G or slower: no preload then. */
export function savingData(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection
  return connection?.saveData === true || connection?.effectiveType === 'slow-2g' || connection?.effectiveType === '2g'
}

const accountsQuery = {
  queryKey: ACCOUNTS_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<Account[]> => listAccounts(signal),
}

/**
 * The screens' data, under the keys the screens read: the Home summary, the accounts, and with
 * filters each account's rule sets, those for all accounts and (with mail) the muted conversations.
 * Each is read from the app's tables alone: nothing here logs in to a mail server. The folder
 * lists, quotas, keywords, signatures and vacation replies do, and are left to their screens.
 */
export async function prefetchScreenData(queryClient: QueryClient, features: ReadonlySet<Feature>): Promise<void> {
  // Each as cached when still fresh; a failure is left to its screen, which reads it again.
  const read = <T>(options: { queryKey: QueryKey; queryFn: (context: { signal: AbortSignal }) => Promise<T> }): Promise<T | undefined> =>
    queryClient.query(options).catch(() => undefined)
  const reads: Promise<unknown>[] = [read(homeQuery)]
  if (features.has('filters') && features.has('mail')) {
    reads.push(read(mutedQuery))
  }
  const accounts = (await read(accountsQuery)) ?? []
  if (features.has('filters')) {
    const owners: RuleSetAccount[] = [...accounts.map((account) => account.id), ALL_ACCOUNTS]
    reads.push(...owners.map((owner) => read(ruleSetsQuery(owner))))
  }
  await Promise.all(reads)
}

/**
 * The code of the screens loaded when first opened that an instance with `features` offers this
 * user (an admin or not), then their data. The others' never: a disabled feature's chunk is not
 * fetched. Home and Users come with the first load; a screen already open is a module already in.
 */
export function preloadTasks(queryClient: QueryClient, features: ReadonlySet<Feature>, isAdmin: boolean): PreloadTask[] {
  const tasks: PreloadTask[] = []
  if (features.has('mail')) {
    tasks.push({ name: 'mail', run: () => import('@/mail/mail-screen.tsx') })
  }
  if (features.has('filters')) {
    tasks.push(
      { name: 'filters', run: () => import('@/filters/filters-screen.tsx') },
      { name: 'rule-set', run: () => import('@/filters/rule-set-screen.tsx') },
      { name: 'filter-draft', run: () => import('@/filters/draft-screen.tsx') },
    )
  }
  if (WRITES_MAIL.some((feature) => features.has(feature))) {
    tasks.push({ name: 'activity', run: () => import('@/activity/activity-screen.tsx') })
  }
  for (const category of offeredCategories(features, isAdmin)) {
    tasks.push({ name: `settings:${category}`, run: CATEGORY_CODE[category] })
  }
  tasks.push({ name: 'data', run: () => prefetchScreenData(queryClient, features) })
  return tasks
}

const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(new Error('aborted'))
      },
      { once: true },
    )
  })

/** After `ms`; the timer goes when `signal` aborts. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
    }, { once: true })
  })
}

/** Once the tab is shown; the listener goes when `signal` aborts. */
function visible(signal: AbortSignal): Promise<void> {
  if (document.visibilityState === 'visible') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const onChange = (): void => {
      if (document.visibilityState === 'visible') {
        document.removeEventListener('visibilitychange', onChange)
        resolve()
      }
    }
    document.addEventListener('visibilitychange', onChange, { signal })
  })
}

/**
 * Once the main thread is idle; a short timer where the browser has no idle callbacks (Safari).
 * Either is cancelled when `signal` aborts.
 */
function idle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    // Both, or neither: a test (or a partial polyfill) may give one alone.
    if (typeof window.requestIdleCallback === 'function' && typeof window.cancelIdleCallback === 'function') {
      const handle = window.requestIdleCallback(() => {
        resolve()
      }, { timeout: IDLE_TIMEOUT_MS })
      signal.addEventListener('abort', () => {
        window.cancelIdleCallback(handle)
      }, { once: true })
    } else {
      void delay(50, signal).then(resolve)
    }
  })
}

/**
 * Runs `tasks` one at a time, each when the tab is shown and the page idle, after the screen open
 * now has settled (`SETTLE_MS`, then its reads done). Stops on data saver or a slow connection, and
 * when `signal` aborts. A task that fails is skipped: its screen loads it again when opened.
 */
export async function preloadScreens(tasks: readonly PreloadTask[], queryClient: QueryClient, signal: AbortSignal): Promise<void> {
  const until = aborted(signal)
  until.catch(() => undefined)
  const wait = (step: Promise<void>): Promise<void> => Promise.race([step, until])
  try {
    await wait(delay(SETTLE_MS, signal))
    for (let round = 0; round < MAX_SETTLE_ROUNDS && queryClient.isFetching() > 0; round += 1) {
      await wait(delay(SETTLE_MS, signal))
    }
    for (const task of tasks) {
      await wait(visible(signal))
      await wait(idle(signal))
      if (savingData()) {
        return
      }
      await task.run().catch((error: unknown) => {
        console.debug('preload failed', task.name, error)
      })
    }
  } catch {
    // Aborted: signed out, or the shell went.
  }
}

/** The users whose preload ran in this page's life, or runs now. */
const preloaded = new Set<string>()

/** Preloads the cold screens once per signed-in user and page load (`preloadScreens`). */
export function usePreloadScreens(features: ReadonlySet<Feature>, isAdmin: boolean, username: string): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (preloaded.has(username) || savingData()) {
      return
    }
    preloaded.add(username)
    const controller = new AbortController()
    let finished = false
    void preloadScreens(preloadTasks(queryClient, features, isAdmin), queryClient, controller.signal).then(() => {
      finished = true
    })
    return () => {
      // Cut short (a remount, a sign-out): the next mount starts it again.
      if (!finished) {
        controller.abort()
        preloaded.delete(username)
      }
    }
  }, [queryClient, features, isAdmin, username])
}

/**
 * Forgets whose preload ran: on sign-out, which empties the cache, so the next user signed in (the
 * same one again too) has their data preloaded; the code already in loads again at no cost.
 */
export function forgetPreloaded(): void {
  preloaded.clear()
}
