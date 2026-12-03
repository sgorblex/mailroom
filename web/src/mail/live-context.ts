import { createContext, useContext, useEffect, useRef } from 'react'

import type { AccountId } from '@/api/accounts.ts'
import type { LiveEvent } from '@/api/mail.ts'

/** The folder a browser shows: the live updates stream holds its viewing interest. */
export interface Viewing {
  account: AccountId
  folder: string
}

/** `connecting` until the stream first opens; `reconnecting` from a failure until it opens again. */
export type LiveStatus = 'off' | 'connecting' | 'open' | 'reconnecting'

export interface LiveUpdates {
  status: LiveStatus
  setViewing: (viewing: Viewing | null) => void
  /** The folders of the view shown (`VIEWED_FOLDERS` at most), whose interest the stream holds too. */
  setViewedFolders: (folders: readonly Viewing[]) => void
  /** Calls `listener` with each event; the returned function stops it. */
  subscribe: (listener: (event: LiveEvent) => void) => () => void
}

const OFF: LiveUpdates = {
  status: 'off',
  setViewing: () => undefined,
  setViewedFolders: () => undefined,
  subscribe: () => () => undefined,
}

export const LiveUpdatesContext = createContext<LiveUpdates>(OFF)

export function useLiveStatus(): LiveStatus {
  return useContext(LiveUpdatesContext).status
}

/** The stream holds `viewing`'s interest while the caller is mounted. */
export function useLiveViewing(viewing: Viewing | null): void {
  const { setViewing } = useContext(LiveUpdatesContext)
  const account = viewing?.account
  const folder = viewing?.folder
  useEffect(() => {
    setViewing(account === undefined || folder === undefined ? null : { account, folder })
  }, [setViewing, account, folder])
  useEffect(
    () => () => {
      setViewing(null)
    },
    [setViewing],
  )
}

/** A view's folders one stream holds at most (the API's bound): the worker watches one per account. */
export const VIEWED_FOLDERS = 10

/** The stream holds the interest of a view's `folders` while the caller is mounted. */
export function useLiveViewedFolders(folders: readonly Viewing[]): void {
  const { setViewedFolders } = useContext(LiveUpdatesContext)
  const key = JSON.stringify(folders.map(({ account, folder }) => [account, folder]))
  useEffect(() => {
    const pairs = JSON.parse(key) as [AccountId, string][]
    setViewedFolders(pairs.map(([account, folder]) => ({ account, folder })))
  }, [setViewedFolders, key])
  useEffect(
    () => () => {
      setViewedFolders([])
    },
    [setViewedFolders],
  )
}

/** Calls `listener` (its latest version) with each live event while the caller is mounted. */
export function useLiveEvents(listener: (event: LiveEvent) => void): void {
  const { subscribe } = useContext(LiveUpdatesContext)
  const latest = useRef(listener)
  useEffect(() => {
    latest.current = listener
  })
  useEffect(
    () =>
      subscribe((event) => {
        latest.current(event)
      }),
    [subscribe],
  )
}
