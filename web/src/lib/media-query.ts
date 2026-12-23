import { useCallback, useState, useSyncExternalStore } from 'react'

/** Tailwind's `md`, `lg` and `xl` breakpoints, as media queries; below `md` is a phone (its menus are sheets). */
export const MD_QUERY = '(min-width: 48rem)'
export const LG_QUERY = '(min-width: 64rem)'
export const XL_QUERY = '(min-width: 80rem)'
/** Room for the mail's split view at all, and enough for it unasked: an unfolded foldable or a
 * tablet, but not a phone on its side. */
export const SPLIT_QUERY = '(min-width: 37.5rem)'
export const SPLIT_ROOM_QUERY = '(min-width: 43.75rem) and (min-height: 30rem)'
/** The main pointer is a finger: a touch screen, whatever its width (Tailwind's `pointer-coarse`). */
export const TOUCH_QUERY = '(pointer: coarse)'
/** The OS asks for dark mode. */
export const DARK_QUERY = '(prefers-color-scheme: dark)'
/** The OS asks for less motion. */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/** Whether the window matches `query` now; `fallback` where it cannot tell (no `matchMedia`). */
export function matchesMedia(query: string, fallback: boolean): boolean {
  return typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback
}

/** Whether the window matches `query`, following it as it changes; `fallback` where it cannot tell. */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (typeof window.matchMedia !== 'function') {
        return () => undefined
      }
      const media = window.matchMedia(query)
      media.addEventListener('change', listener)
      return () => {
        media.removeEventListener('change', listener)
      }
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => matchesMedia(query, fallback))
}

/**
 * Whether the window was a phone's (below `md`) when the caller mounted: what a menu, a picker or
 * a dialog opens as, kept while it is open. Desktop where it cannot tell.
 */
export function usePhoneAtOpen(): boolean {
  const [phone] = useState(() => !matchesMedia(MD_QUERY, true))
  return phone
}
