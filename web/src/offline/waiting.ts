import { useSyncExternalStore } from 'react'

import { canKeep, OFFLINE_META } from './config.ts'
import { isQueueChanged, parseQueue, QUEUE_PATH, waitingRefs, type DroppedAction } from './queue.ts'

/**
 * Which messages wait on the queue of actions done offline (`queue.ts`), as the page reads it from
 * the worker's record: read once something follows it, and again at each word of the worker's
 * that the queue changed. The worker's word of what the server refused goes to `onDropped`'s
 * listeners (the mail screen's toast).
 */
const NONE: ReadonlySet<string> = new Set()
let waiting: ReadonlySet<string> = NONE
const listeners = new Set<() => void>()
const droppedListeners = new Set<(dropped: DroppedAction[]) => void>()
let following: (() => void) | null = null
/** Reads that overlap answer in turn: the last asked is the one shown. */
let reads = 0

async function readWaiting(): Promise<void> {
  reads += 1
  const read = reads
  let next: ReadonlySet<string> = NONE
  if (canKeep()) {
    try {
      const kept = await caches.match(QUEUE_PATH, { cacheName: OFFLINE_META })
      const refs = kept === undefined ? NONE : waitingRefs(parseQueue(await kept.json()))
      next = refs.size === 0 ? NONE : refs
    } catch {
      next = NONE
    }
  }
  if (read !== reads) {
    return
  }
  if (next.size !== waiting.size || [...next].some((ref) => !waiting.has(ref))) {
    waiting = next
    for (const listener of listeners) {
      listener()
    }
  }
}

function follow(): () => void {
  const container = typeof navigator === 'undefined' ? undefined : (navigator.serviceWorker as ServiceWorkerContainer | undefined)
  if (typeof container?.addEventListener !== 'function') {
    return () => undefined
  }
  const onMessage = (event: MessageEvent<unknown>): void => {
    if (isQueueChanged(event.data)) {
      void readWaiting()
      if (event.data.dropped.length > 0) {
        for (const listener of droppedListeners) {
          listener(event.data.dropped)
        }
      }
    }
  }
  container.addEventListener('message', onMessage)
  return () => {
    container.removeEventListener('message', onMessage)
  }
}

function subscribe(listener: () => void): () => void {
  following ??= follow()
  // The first row to show it reads the queue, whoever followed the worker first.
  if (listeners.size === 0) {
    void readWaiting()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    stopIfUnfollowed()
  }
}

function stopIfUnfollowed(): void {
  if (listeners.size === 0 && droppedListeners.size === 0) {
    following?.()
    following = null
  }
}

/** The refs of the messages actions done offline wait on. */
export function useWaitingRefs(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => waiting, () => NONE)
}

/** Calls `listener` with what the server refused of the queue as it was sent; answers the unsubscribe. */
export function onDropped(listener: (dropped: DroppedAction[]) => void): () => void {
  following ??= follow()
  droppedListeners.add(listener)
  return () => {
    droppedListeners.delete(listener)
    stopIfUnfollowed()
  }
}
