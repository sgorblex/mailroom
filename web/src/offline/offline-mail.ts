import { useCallback, useEffect, useState } from 'react'

import { requestAnswered, requestFailed, serverReached } from '@/lib/connection.ts'

import { isQueueChanged, type QueueChanged } from './queue.ts'
import { CONFIG_CHANGED, canKeep, isConfigChanged, isReached, readConfig, wipeOffline, writeConfig, type ConfigChanged, type OfflineConfig } from './config.ts'

/** How often the page notes, at most, that the server answered this device as signed in. */
export const SEEN_EVERY_MS = 60 * 60_000

/** Tells the worker the config changed, so it reads it again (it keeps it in memory). */
function tellWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return
  }
  navigator.serviceWorker.controller?.postMessage({ type: CONFIG_CHANGED } satisfies ConfigChanged)
}

const listeners = new Set<() => void>()

function changed(): void {
  tellWorker()
  for (const listener of listeners) {
    listener()
  }
}

let writes: Promise<unknown> = Promise.resolve()

/** Runs `work` once every change of the config asked before it is done, so that none is lost to
 * another read before it was written, and none writes the config back once it was wiped. */
function serially(work: () => Promise<void>): Promise<void> {
  const done = writes.then(work, work)
  writes = done.catch(() => undefined)
  return done
}

/** Follows the worker's word that it changed the config (it wipes a device unseen too long): every
 * reader of it reads it again; its word on the server, asked behind an answer kept on this device
 * (`REACHED`), which the page's connection takes as its own request's; and its word on the queue
 * of actions done offline, for `onQueue`. Returns what stops it. */
export function followWorker(onQueue: (changed: QueueChanged) => void = () => undefined): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return () => undefined
  }
  const container = navigator.serviceWorker
  const onMessage = (event: MessageEvent<unknown>): void => {
    if (isConfigChanged(event.data)) {
      for (const listener of listeners) {
        listener()
      }
    } else if (isQueueChanged(event.data)) {
      onQueue(event.data)
    } else if (isReached(event.data)) {
      if (event.data.ok) {
        requestAnswered()
      } else if (!serverReached()) {
        // Only reads sent before the server first answered are asked behind: a late word of one
        // says nothing about the connection since.
        requestFailed(new TypeError('Mailroom did not answer'))
      }
    }
  }
  container.addEventListener('message', onMessage)
  return () => {
    container.removeEventListener('message', onMessage)
  }
}

/** Changes the config as it is kept by the time the change runs, and tells every reader of it;
 * nothing, when *Offline mail* is off by then. */
export function changeConfig(change: (config: OfflineConfig) => OfflineConfig): Promise<void> {
  return serially(async () => {
    const config = await readConfig()
    if (config !== null) {
      await writeConfig(change(config))
      changed()
    }
  })
}

/** Deletes what is kept for reading offline and the config, and tells every reader of it. */
export function wipeKeptMail(): Promise<void> {
  return serially(async () => {
    await wipeOffline()
    changed()
  })
}

/** Turns *Offline mail* on for `user`, keeping each account's INBOX to begin with, and asks the
 * browser to keep the data (it may refuse, or ask the user). */
export async function turnOn(user: string, now = Date.now()): Promise<void> {
  await serially(async () => {
    await writeConfig({ user, folders: {}, since: now, seenAt: now, syncedAt: null })
    changed()
  })
  try {
    await navigator.storage.persist()
  } catch {
    // No storage manager here: the browser decides when to clear it.
  }
}

/** The config as kept now, followed as it changes; `undefined` while it is read. */
export function useOfflineConfig(): OfflineConfig | null | undefined {
  const [config, setConfig] = useState<OfflineConfig | null | undefined>(undefined)
  const reload = useCallback(() => {
    void readConfig().then(setConfig)
  }, [])
  useEffect(() => {
    reload()
    listeners.add(reload)
    return () => {
      listeners.delete(reload)
    }
  }, [reload])
  return config
}

/**
 * What keeping mail on this device follows of the signed-in user (`docs/requirements/offline.md`,
 * *Wiped*): signed out (a sign-out, or the server ending the session), everything kept is deleted;
 * another user signed in, too; the user signed in with the server answering, the config notes it
 * (`seenAt`, at most every `SEEN_EVERY_MS`), which the worker checks before it answers offline.
 */
export async function followSignedIn(user: string | null, answeredOnline: boolean, now = Date.now()): Promise<void> {
  if (!canKeep()) {
    return
  }
  const config = await readConfig()
  // Wiped even without a config to read: what was kept must not outlive whose it was.
  if (user === null || (config !== null && config.user !== user)) {
    await wipeKeptMail()
    return
  }
  if (config !== null && answeredOnline && now - config.seenAt >= SEEN_EVERY_MS) {
    await changeConfig((kept) => (kept.user === user ? { ...kept, seenAt: now } : kept))
  }
}
