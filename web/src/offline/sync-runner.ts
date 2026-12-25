import { useSyncExternalStore } from 'react'

import { listAccountKeywords, listAccounts } from '@/api/accounts.ts'
import { fetchSession } from '@/api/auth.ts'
import { listMailFolders, listMessages, listTextSenders, listViews, messageHtmlUrl, messagePartUrl, messageTextUrl, readMessage, readThread, threadUrl, viewMessages } from '@/api/mail.ts'
import { listQuickViews } from '@/api/quick-views.ts'
import { listTags } from '@/api/tags.ts'

import { KEEP_ONLY, OFFLINE_CACHE, OFFLINE_META, readConfig, type KeepOnly, type OfflineConfig } from './config.ts'
import { INDEX_PATH, keptRefs, parseIndex, refsWithoutText, type KeptIndex } from './policy.ts'
import { changeConfig } from './offline-mail.ts'
import { syncKept, type SyncReads } from './sync.ts'

/** How often the open app syncs, while it is online and Offline mail is on. */
export const SYNC_EVERY_MS = 15 * 60_000

/** How often an open app looks whether a sync is due. */
export const SYNC_CHECK_MS = 60_000

/** What a sync keeps, to tell whether the last one kept the same: the folders and the list choices. */
export function syncKey(config: OfflineConfig, choices: ListChoices): string {
  const folders = Object.entries(config.folders)
    .map(([account, paths]) => [account, [...paths].sort()] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify({ folders, grouped: choices.grouped, included: choices.included, dark: choices.dark })
}

/** Whether a sync is due at `now`: none yet, the last one more than `SYNC_EVERY_MS` ago, or it kept
 * other folders or choices. An app opened again soon after its last sync opens without one. */
export function syncDue(config: OfflineConfig, choices: ListChoices, now: number): boolean {
  return config.syncedAt === null || now - config.syncedAt >= SYNC_EVERY_MS || config.syncedWith !== syncKey(config, choices)
}

/** What the screens read the lists with: the signed-in user's choices. */
export interface ListChoices {
  grouped: boolean
  /** *All inboxes* takes in INBOX's subfolders. */
  included: boolean
  /** The theme the device shows: its HTML documents are kept so. */
  dark: boolean
}

/** `skipped`: the accounts the last sync could not read (their login refused, say). */
export type SyncState = { kind: 'idle'; skipped?: string[] } | { kind: 'syncing' } | { kind: 'failed' }

let state: SyncState = { kind: 'idle' }
let running: AbortController | null = null
const listeners = new Set<() => void>()

function setState(next: SyncState): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

/** Whether a sync runs now, or the last one failed. */
export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => state,
    () => state,
  )
}

function readsFor(choices: ListChoices): SyncReads {
  return {
    around: async (signal) => {
      await Promise.all([fetchSession(signal), listViews(signal), listQuickViews(signal), listTags(signal), listAccountKeywords(signal), listTextSenders(signal)])
    },
    accounts: (signal) => listAccounts(signal),
    folders: (account, signal) => listMailFolders(account, signal),
    folderPage: (account, folder, cursor, signal) => listMessages(account, { folder, cursor, grouped: choices.grouped }, signal),
    viewPage: (view, cursor, signal) => viewMessages(view, cursor, signal, { grouped: choices.grouped, subfolders: choices.included }),
    message: (ref, signal) => readMessage(ref, {}, signal),
    text: (ref, signal) => readFully(messageTextUrl(ref), signal),
    thread: (ref, signal) => readThread(ref, signal),
    keptThread: async (ref) => {
      const kept = await caches.match(threadUrl(ref), { cacheName: OFFLINE_CACHE })
      if (kept === undefined) {
        return null
      }
      const { messages } = (await kept.json()) as { messages?: { ref?: unknown }[] }
      return (messages ?? []).flatMap((message) => (typeof message.ref === 'string' ? [message.ref] : []))
    },
    document: (ref, signal) => readFully(messageHtmlUrl(ref, false, choices.dark).replace(/#.*$/, ''), signal),
    part: (ref, part, signal) => readFully(messagePartUrl(ref, part), signal),
    keptRefs: async () => new Set(keptRefs(await keptIndex())),
    refsWithoutText: async () => new Set(refsWithoutText(await keptIndex())),
    pause: (ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      }),
  }
}

async function keptIndex(): Promise<KeptIndex> {
  const kept = await caches.match(INDEX_PATH, { cacheName: OFFLINE_META })
  return parseIndex(kept === undefined ? null : await kept.json())
}

/** Reads `url` to its end, for the worker to keep. */
async function readFully(url: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, { credentials: 'include', signal })
  await response.arrayBuffer()
}

/** The lock one sync holds across the app's open pages, so that two tabs do not both read it all. */
const SYNC_LOCK = 'mailroom-offline-sync'

/** Runs `work` holding `SYNC_LOCK`, unless another page holds it (then nothing runs); without
 * Web Locks, it runs. */
async function aloneAcrossPages(work: () => Promise<void>): Promise<void> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    await work()
    return
  }
  await navigator.locks.request(SYNC_LOCK, { ifAvailable: true }, async (lock) => {
    if (lock !== null) {
      await work()
    }
  })
}

/**
 * Syncs the mail kept on this device (with `whenDue`, only when `syncDue`), unless a sync runs
 * already, here or in another page: reads
 * what is to be kept, then tells the worker to drop the rest (unless a list was refused) and notes
 * when it ended. Needs the
 * worker to control the page, as it is the one that keeps; without it, nothing runs. Only the
 * sync running says how it went: one stopped (`stopSync`) says nothing more.
 */
export async function runSync(choices: ListChoices, { whenDue = false }: { whenDue?: boolean } = {}): Promise<void> {
  const worker = typeof navigator === 'undefined' ? null : (('serviceWorker' in navigator ? navigator.serviceWorker.controller : null) ?? null)
  const config = await readConfig()
  if (running !== null || config === null || worker === null || (whenDue && !syncDue(config, choices, Date.now()))) {
    return
  }
  const abort = new AbortController()
  running = abort
  const report = (next: SyncState): void => {
    if (running === abort) {
      setState(next)
    }
  }
  try {
    let skipped: string[] = []
    await aloneAcrossPages(async () => {
      report({ kind: 'syncing' })
      const result = await syncKept(config, readsFor(choices), abort.signal)
      if (abort.signal.aborted) {
        return
      }
      skipped = result.skipped
      // A list refused leaves its kept mail out of `refs`: keep it until a sync reads them all.
      if (!result.partial) {
        worker.postMessage({ type: KEEP_ONLY, refs: [...result.refs] } satisfies KeepOnly)
      }
      const syncedWith = syncKey(config, choices)
      await changeConfig((kept) => (kept.user === config.user ? { ...kept, syncedAt: Date.now(), syncedWith } : kept))
    })
    report(skipped.length > 0 ? { kind: 'idle', skipped } : { kind: 'idle' })
  } catch {
    report(abort.signal.aborted ? { kind: 'idle' } : { kind: 'failed' })
  } finally {
    if (running === abort) {
      running = null
    }
  }
}

/** Stops the sync running, if any (offline, signed out, turned off, its choices changed). */
export function stopSync(): void {
  if (running !== null) {
    running.abort()
    running = null
    setState({ kind: 'idle' })
  }
}
