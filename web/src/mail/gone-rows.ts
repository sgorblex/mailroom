import type { QueryClient } from '@tanstack/react-query'

/**
 * How long a row moved away (trashed, archived, moved) stays hidden after the mail screen that
 * moved it is gone. Lists are read again from the server, whose index can list the message until it
 * has caught up with the move: on a slow server such as Gmail, the row came back for a while when
 * the mail screen was opened again (Settings and back, the app resumed, a notification opened).
 */
export const GONE_FOR_MS = 5 * 60_000

/** Per query client, so each app (and each test) keeps its own: when each ref was moved away. */
const goneByClient = new WeakMap<QueryClient, Map<string, number>>()

function goneOf(client: QueryClient): Map<string, number> {
  let gone = goneByClient.get(client)
  if (gone === undefined) {
    gone = new Map()
    goneByClient.set(client, gone)
  }
  return gone
}

/** The refs moved away in the last `GONE_FOR_MS`, which a new mail screen keeps hidden. */
export function recentlyGone(client: QueryClient, now: number = Date.now()): ReadonlySet<string> {
  const gone = goneOf(client)
  for (const [ref, at] of gone) {
    if (now - at >= GONE_FOR_MS) {
      gone.delete(ref)
    }
  }
  return new Set(gone.keys())
}

/** Keeps the store in step with the screen's hidden rows: those newly hidden noted now, those shown again (Undo, a refusal) forgotten. */
export function noteGone(client: QueryClient, before: ReadonlySet<string>, after: ReadonlySet<string>, now: number = Date.now()): void {
  const gone = goneOf(client)
  for (const ref of after) {
    if (!before.has(ref)) {
      gone.set(ref, now)
    }
  }
  for (const ref of before) {
    if (!after.has(ref)) {
      gone.delete(ref)
    }
  }
}
