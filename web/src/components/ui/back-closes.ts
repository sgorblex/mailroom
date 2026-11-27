import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { useRouter, type AnyRouter, type RouterHistory } from '@tanstack/react-router'

/** Closes a sheet (or anything `useBackCloses` keeps), then runs `then` once it is gone, and its history entry with it. */
export type SheetClose = (then?: () => void) => void

// The history entry an open sheet adds, so that Back closes it: how many sheets are open over the
// page, kept beside the router's own state.
const KEY = 'mailroomSheets'
/** The sheets open now. */
let openSheets = 0
/** What to run as each Back this module asked for lands, oldest first: one entry per pending Back. */
const pending: (() => void)[] = []

function depthOf(state: unknown): number {
  const value = typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[KEY] : undefined
  return typeof value === 'number' ? value : 0
}

/** A move through the history: `popped` by Back or Forward (else a push or a replace), `backward` by Back. */
interface Move {
  popped: boolean
  backward: boolean
  depth: number
}

/** The history the sheets' entries go in: the router's, or the window's where there is no router (a component tested alone). */
interface Entries {
  depth: () => number
  push: (depth: number) => void
  back: () => void
  listen: (listener: (move: Move) => void) => () => void
}

/**
 * The router's history, so that it knows of each entry: pushed at the same address, through the
 * router (a raw `pushState`, which TanStack wraps, would reach it as a push it did not make, and the
 * Back over it as a `GO 0`, which a navigation blocker undoes by going 0, a reload); `ignoreBlocker`,
 * as neither leaves the page. The router loads the same matches again on each, finding nothing new.
 */
function routerEntries(history: RouterHistory): Entries {
  return {
    depth: () => depthOf(history.location.state),
    push: (depth) => {
      history.push(history.location.href, { ...history.location.state, [KEY]: depth }, { ignoreBlocker: true })
      history.flush()
    },
    back: () => {
      history.back({ ignoreBlocker: true })
    },
    listen: (listener) =>
      history.subscribe(({ location, action }) => {
        listener({
          popped: action.type !== 'PUSH' && action.type !== 'REPLACE',
          backward: action.type === 'BACK' || (action.type === 'GO' && action.index < 0),
          depth: depthOf(location.state),
        })
      }),
  }
}

const windowEntries: Entries = {
  depth: () => depthOf(window.history.state),
  push: (depth) => {
    const state: unknown = window.history.state
    window.history.pushState({ ...(typeof state === 'object' ? state : {}), [KEY]: depth }, '')
  },
  back: () => {
    window.history.back()
  },
  listen: (listener) => {
    const onPopState = (): void => {
      // Which way is not known here: no entry left behind is passed over.
      listener({ popped: true, backward: false, depth: depthOf(window.history.state) })
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  },
}

const ofRouter = new WeakMap<RouterHistory, Entries>()

function entriesOf(router: AnyRouter | null): Entries {
  if (router === null) {
    return windowEntries
  }
  const history = router.history as RouterHistory
  let entries = ofRouter.get(history)
  if (entries === undefined) {
    entries = routerEntries(history)
    ofRouter.set(history, entries)
    watch(entries)
  }
  return entries
}

/** Goes back once, running `then` when it lands. */
function back(entries: Entries, then: () => void): void {
  pending.push(then)
  entries.back()
}

const watched = new WeakSet<Entries>()

/**
 * Runs what each Back of this module waits for, as it lands; and going back onto a sheet's entry no
 * sheet holds (a page pushed over an open sheet, or the page reloaded) goes back over it too, so
 * that no Back is spent on it.
 */
function watch(entries: Entries): void {
  if (watched.has(entries)) {
    return
  }
  watched.add(entries)
  entries.listen((move) => {
    if (!move.popped) {
      return
    }
    const run = pending.shift()
    if (run !== undefined) {
      run()
    } else if (move.backward && move.depth > openSheets) {
      back(entries, () => undefined)
    }
  })
}

/**
 * Back closes the sheet: an entry is pushed when it opens, and leaving it closes the sheet. Every
 * other close goes back over that entry first, so whatever runs after it (a page an item opens)
 * comes after the entry rather than on top of it; it closes once, however often it is asked
 * (a double tap), and `then` runs once, when the Back lands, even if the caller unmounted the sheet
 * meanwhile. A page pushed over it, or replacing its entry, closes it without going back. A sheet
 * unmounted by its caller drops its entry a moment later, unless another sheet took it over at once
 * (Strict Mode mounts twice) or a Back already pending takes it. Not `active` (a desktop's dialog),
 * it adds no entry and `close` just calls `onClose`, then `then`, once.
 */
export function useBackCloses(onClose: () => void, active = true): SheetClose {
  // Compiled, two sheets open at once (one opened from the other) swapped their effects' state.
  'use no memo'
  // A component tested alone has no router: the window's history then.
  const entries = entriesOf(useRouter({ warn: false }) as AnyRouter | null)
  const latest = useRef(onClose)
  useEffect(() => {
    latest.current = onClose
  })
  const level = useRef(0)
  /** Set once the sheet is closing: a second close, a Back or a navigation then do nothing more. */
  const closing = useRef(false)

  useEffect(() => {
    if (!active) {
      return undefined
    }
    watch(entries)
    openSheets += 1
    const mine = openSheets
    level.current = mine
    if (entries.depth() < mine) {
      entries.push(mine)
    }
    const stop = entries.listen((move) => {
      if (move.depth < mine && !closing.current) {
        closing.current = true
        // Back closes it at once; a navigation, from wherever it was made, in its own time.
        if (move.popped) {
          flushSync(latest.current)
        } else {
          latest.current()
        }
      }
    })
    return () => {
      stop()
      openSheets -= 1
      window.setTimeout(() => {
        if (entries.depth() - pending.length > openSheets) {
          back(entries, () => undefined)
        }
      })
    }
    // Whether it is active is settled when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

  return (then) => {
    if (closing.current) {
      return
    }
    closing.current = true
    if (!active) {
      latest.current()
      then?.()
    } else if (level.current > 0 && entries.depth() >= level.current) {
      back(entries, () => {
        flushSync(latest.current)
        then?.()
      })
    } else {
      flushSync(latest.current)
      then?.()
    }
  }
}
