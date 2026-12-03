import { createContext, useContext, useEffect } from 'react'

import type { PaletteItem } from './palette.ts'

/**
 * The entries the pages give the palette, by source: a page sets its own while mounted, the
 * palette reads them all. Its snapshot stays the same array until a source changes.
 */
export interface PaletteEntries {
  set: (source: string, items: readonly PaletteItem[] | null) => void
  subscribe: (listener: () => void) => () => void
  snapshot: () => readonly PaletteItem[]
}

export function paletteEntries(): PaletteEntries {
  const sources = new Map<string, readonly PaletteItem[]>()
  const listeners = new Set<() => void>()
  let snapshot: readonly PaletteItem[] | null = null
  return {
    set: (source, items) => {
      if (items === null) {
        sources.delete(source)
      } else {
        sources.set(source, items)
      }
      snapshot = null
      for (const listener of listeners) {
        listener()
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => (snapshot ??= [...sources.values()].flat()),
  }
}

export interface Palette {
  open: boolean
  toggle: () => void
  entries: PaletteEntries
}

/** The app shell's command palette; `null` outside it. */
export const PaletteContext = createContext<Palette | null>(null)

export function usePalette(): Palette | null {
  return useContext(PaletteContext)
}

/**
 * Gives the palette `items` under `source` while the calling component is mounted, as they are at
 * its latest render; nothing outside the shell.
 */
export function usePaletteItems(source: string, items: readonly PaletteItem[]): void {
  const entries = usePalette()?.entries
  useEffect(() => {
    entries?.set(source, items)
  })
  useEffect(
    () => () => {
      entries?.set(source, null)
    },
    [entries, source],
  )
}
