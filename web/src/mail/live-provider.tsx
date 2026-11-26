import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

import {
  changeLiveViewing,
  LIVE_EVENT_TYPES,
  mailEventsUrl,
  parseLiveEvent,
  type IndexStatus,
  type LiveEvent,
  type MailFolder,
} from '@/api/mail.ts'
import { setShownPlace } from '@/push/service-worker.ts'

import { DesktopNotifications } from './desktop-notifications.tsx'
import { LiveUpdatesContext, type LiveStatus, type LiveUpdates, type Viewing } from './live-context.ts'
import { liveCountReach } from './live-counts.ts'
import { ALL_FOLDERS_KEY, ALL_MESSAGES_KEY, foldersKey, INDEX_KEY, indexStatusKey } from './queries.ts'
import { isSameFolder } from './triage-context.ts'

/** The wait before the first reconnect, doubled after each failure up to `MAX_BACKOFF_MS`. */
const FIRST_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000

/** What every event does to the cache, whichever screen is open: counts and index statuses. */
function applyEvent(queryClient: QueryClient, event: LiveEvent): void {
  if (event.type === 'folder_changed') {
    const folders = queryClient.getQueryData<MailFolder[]>(foldersKey(event.account))
    const reach = liveCountReach(folders, event)
    if (folders === undefined || reach === null) {
      return
    }
    if (reach.kind === 'account') {
      // On Gmail INBOX and the labels read from All Mail: their counts are not in the event.
      void queryClient.invalidateQueries({ queryKey: foldersKey(event.account) })
      return
    }
    queryClient.setQueryData<MailFolder[]>(
      foldersKey(event.account),
      folders.map((folder) => (folder === reach.folder ? { ...folder, unread: event.unread, total: event.total } : folder)),
    )
  } else if (event.type === 'sync') {
    queryClient.setQueriesData<IndexStatus>({ queryKey: indexStatusKey(event.account) }, (status) =>
      status === undefined
        ? status
        : {
            ...status,
            folders: status.folders.map((folder) =>
              folder.indexed_as === 'folder' && isSameFolder(folder.path, event.folder)
                ? { ...folder, state: event.state, indexed: event.progress }
                : folder,
            ),
          },
    )
  }
}

/** A name for this page's stream, which the server knows it by (`changeLiveViewing`). */
function streamName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Read through a call: a ref another callback changes while this one awaits. */
const streamOpen = (held: { current: Viewing | null | undefined }): boolean => held.current !== undefined

const sameViewing = (a: Viewing | null, b: Viewing | null): boolean =>
  a === b || (a !== null && b !== null && a.account === b.account && a.folder === b.folder)

/**
 * The signed-in user's live updates stream: one EventSource to `/mail/events`, named by this
 * page, opened with the folder the mail screen views, and pointed at another folder in place when
 * that changes (`changeLiveViewing`; opened again only when the server no longer knows it). After
 * a failure it opens again with a backoff and the last event's id it received, so that the server
 * sends first what it missed while it kept it; what the screen shows is read again all the same.
 * New mail shows as desktop notifications (`DesktopNotifications`).
 */
export function LiveUpdatesProvider({ children }: { children: ReactNode }): ReactElement {
  const queryClient = useQueryClient()
  const [viewing, setViewingState] = useState<Viewing | null>(null)
  const [status, setStatus] = useState<LiveStatus>(() => (typeof EventSource === 'undefined' ? 'off' : 'connecting'))
  const listeners = useRef(new Set<(event: LiveEvent) => void>())
  const failures = useRef(0)
  // The folder the page views now, and the one the server holds for the open stream (null
  // while none is open).
  const wanted = useRef<Viewing | null>(null)
  const held = useRef<Viewing | null | undefined>(undefined)
  const moving = useRef(false)
  const reopen = useRef<() => void>(() => undefined)
  const [name] = useState(streamName)

  const setViewing = useCallback((next: Viewing | null) => {
    setViewingState((current) =>
      current?.account === next?.account && current?.folder === next?.folder ? current : next,
    )
  }, [])
  const subscribe = useCallback((listener: (event: LiveEvent) => void) => {
    listeners.current.add(listener)
    return () => {
      listeners.current.delete(listener)
    }
  }, [])

  /** Points the open stream at the folder viewed now, one request at a time; a stream the server
   * no longer knows is opened again. */
  const follow = useCallback(async (): Promise<void> => {
    if (moving.current) {
      return
    }
    moving.current = true
    try {
      while (held.current !== undefined && !sameViewing(held.current, wanted.current)) {
        const next = wanted.current
        try {
          await changeLiveViewing(name, next)
        } catch {
          reopen.current()
          return
        }
        // Unless it closed meanwhile: the next one opens on what is wanted then.
        held.current = streamOpen(held) ? next : undefined
      }
    } finally {
      moving.current = false
    }
  }, [name])

  useEffect(() => {
    wanted.current = viewing
    setShownPlace(viewing)
    void follow()
    return () => {
      setShownPlace(null)
    }
  }, [viewing, follow])

  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      return
    }
    let source: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let lastId = ''
    const open = (): void => {
      const opening = wanted.current
      const stream = new EventSource(mailEventsUrl(opening, { name, since: lastId }), { withCredentials: true })
      source = stream
      stream.addEventListener('open', () => {
        if (failures.current > 0) {
          void queryClient.invalidateQueries({ queryKey: ALL_FOLDERS_KEY })
          void queryClient.invalidateQueries({ queryKey: ALL_MESSAGES_KEY })
          void queryClient.invalidateQueries({ queryKey: INDEX_KEY })
        }
        failures.current = 0
        held.current = opening
        setStatus('open')
        void follow()
      })
      // The browser's own reconnect does not back off, nor follows a refusal: this one does both.
      stream.addEventListener('error', () => {
        stream.close()
        held.current = undefined
        const wait = Math.min(FIRST_BACKOFF_MS * 2 ** failures.current, MAX_BACKOFF_MS)
        failures.current += 1
        setStatus('reconnecting')
        retry = setTimeout(open, wait)
      })
      for (const type of LIVE_EVENT_TYPES) {
        stream.addEventListener(type, (message) => {
          const received = message as MessageEvent<string>
          if (received.lastEventId !== '') {
            lastId = received.lastEventId
          }
          const event = parseLiveEvent(type, received.data)
          if (event === null) {
            return
          }
          applyEvent(queryClient, event)
          for (const listener of listeners.current) {
            listener(event)
          }
        })
      }
    }
    reopen.current = () => {
      if (source?.readyState === EventSource.OPEN) {
        source.close()
        held.current = undefined
        open()
      }
    }
    open()
    return () => {
      clearTimeout(retry)
      source?.close()
      held.current = undefined
      reopen.current = () => undefined
    }
  }, [queryClient, name, follow])

  const value = useMemo<LiveUpdates>(() => ({ status, setViewing, subscribe }), [status, setViewing, subscribe])
  return (
    <LiveUpdatesContext value={value}>
      <DesktopNotifications viewing={viewing} />
      {children}
    </LiveUpdatesContext>
  )
}
