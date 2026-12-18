/**
 * The app's own files, kept by the service worker so that the installed app opens without a
 * connection (`docs/requirements/offline.md`, *Opens offline*): the build lists them into the
 * worker (`vite.config.ts`), which therefore changes with every build that changes a file.
 */

/** The build's files and a name for that set; none in development, where nothing is kept. */
export interface Shell {
  version: string
  files: readonly string[]
}

/** The page the app answers every one of its paths with. */
export const APP_PAGE = '/index.html'

/** How long a page of the app's waits on the network before the kept one answers: a network that
 * never answers (a signal too weak, a Wi-Fi without internet) would leave the app opening forever. */
export const PAGE_WAIT_MS = 3000

/**
 * `answer` when it comes within `ms`, else null (the caller answers what it kept): at once where
 * the device says it has no connection. Rejects as `answer` does within the wait; past it, a
 * rejection is the caller's to take, if it still waits on `answer`.
 */
export function answerWithin<T>(answer: Promise<T>, ms: number, online: boolean): Promise<T | null> {
  if (!online) {
    answer.catch(() => undefined)
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      answer.catch(() => undefined)
      resolve(null)
    }, ms)
    answer.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/** What every kept set is named after, so that a new worker finds the sets it replaces. */
export const SHELL_PREFIX = 'mailroom-shell-'

/** The page's message asking the waiting worker to take over (*Reload* on the new version's note). */
export const TAKE_OVER = 'mailroom:take-over'

export interface TakeOver {
  type: typeof TAKE_OVER
}

/** The worker's message to every page of the app's once it replaced another version's files. */
export const REPLACED = 'mailroom:replaced'

export interface Replaced {
  type: typeof REPLACED
}

export function isReplaced(data: unknown): data is Replaced {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === REPLACED
}

export function isTakeOver(data: unknown): data is TakeOver {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === TAKE_OVER
}

/** The cache the files of `shell` are kept in. */
export function shellCache(shell: Shell): string {
  return `${SHELL_PREFIX}${shell.version}`
}

/** The kept sets a worker keeping `shell` drops as it takes over: every other one. */
export function replacedShells(names: readonly string[], shell: Shell): string[] {
  const kept = shellCache(shell)
  return names.filter((name) => name.startsWith(SHELL_PREFIX) && name !== kept)
}

/** Paths the server answers itself, never with the app's page. */
const SERVER_PATHS = ['/api/', '/mcp/', '/oauth/', '/.well-known/']

/** A path of the app's own pages, which a navigation offline is answered with the kept page for. */
export function isAppPath(path: string): boolean {
  if (path === '/sw.js' || SERVER_PATHS.some((prefix) => path === prefix.replace(/\/$/, '') || path.startsWith(prefix))) {
    return false
  }
  // A file of the build's or the public folder's (a dot in its last segment) is no page.
  const last = path.slice(path.lastIndexOf('/') + 1)
  return !last.includes('.')
}

/** How the worker answers a GET of the origin's: the app's page, a kept file, or not at all. */
export type ShellAnswer = 'page' | 'file' | null

export function shellAnswer(shell: Shell, url: URL, origin: string, navigation: boolean): ShellAnswer {
  if (shell.files.length === 0 || url.origin !== origin) {
    return null
  }
  if (navigation) {
    return isAppPath(url.pathname) ? 'page' : null
  }
  return url.search === '' && shell.files.includes(url.pathname) ? 'file' : null
}
