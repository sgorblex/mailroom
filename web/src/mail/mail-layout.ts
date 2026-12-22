import { useCallback } from 'react'

import { readDevicePref, useDevicePref } from '@/lib/device-prefs.ts'
import { LG_QUERY, matchesMedia, SPLIT_QUERY, SPLIT_ROOM_QUERY, TOUCH_QUERY, useMediaQuery } from '@/lib/media-query.ts'

/**
 * How the mail screen is laid out: `desktop`, three panes, on a wide screen (`lg`) with a mouse;
 * `split`, the phone's header over the list and the message side by side, on a foldable or a
 * tablet; `single`, one pane at a time. The screen carries it as `data-mail-layout`, which the
 * `desktop:` and `split:` variants of the styles read.
 */
export type MailLayout = 'desktop' | 'split' | 'single'

/** This device's choice of the split view: `auto` splits a screen with room for it (`SPLIT_ROOM_QUERY`). */
export type SplitChoice = 'auto' | 'on' | 'off'

const SPLIT_PREF = 'mail.splitView'
const AUTO: SplitChoice = 'auto'
const isChoice = (value: unknown): value is SplitChoice => value === 'auto' || value === 'on' || value === 'off'

interface Screen {
  /** At least `lg` wide. */
  wide: boolean
  /** Used with a finger. */
  touch: boolean
  /** Wide enough to be split at all. */
  splittable: boolean
  /** With room enough to be split unasked. */
  roomy: boolean
}

export function layoutOf(choice: SplitChoice, { wide, touch, splittable, roomy }: Screen): MailLayout {
  if (wide && !touch) {
    return 'desktop'
  }
  return splittable && (choice === 'on' || (choice === 'auto' && roomy)) ? 'split' : 'single'
}

/** The choice that turns the split view `on` or off: `auto` where that gives the same. */
export function splitChoice(on: boolean, roomy: boolean): SplitChoice {
  if (on === roomy) {
    return 'auto'
  }
  return on ? 'on' : 'off'
}

/** The layout now, for a caller outside React's render. */
export function currentMailLayout(): MailLayout {
  return layoutOf(readDevicePref(SPLIT_PREF, AUTO, isChoice), {
    wide: matchesMedia(LG_QUERY, true),
    touch: matchesMedia(TOUCH_QUERY, false),
    splittable: matchesMedia(SPLIT_QUERY, true),
    roomy: matchesMedia(SPLIT_ROOM_QUERY, true),
  })
}

/** The layout, following the window and this device's choice. */
export function useMailLayout(): MailLayout {
  return useSplitView().layout
}

/** The layout, whether this screen can turn the split view on or off, and what does. */
export function useSplitView(): { layout: MailLayout; offered: boolean; toggle: () => void } {
  const [choice, setChoice] = useDevicePref(SPLIT_PREF, AUTO, isChoice)
  const wide = useMediaQuery(LG_QUERY, true)
  const touch = useMediaQuery(TOUCH_QUERY, false)
  const splittable = useMediaQuery(SPLIT_QUERY, true)
  const roomy = useMediaQuery(SPLIT_ROOM_QUERY, true)
  const layout = layoutOf(choice, { wide, touch, splittable, roomy })
  const toggle = useCallback(() => {
    setChoice(splitChoice(layout !== 'split', roomy))
  }, [setChoice, layout, roomy])
  return { layout, offered: layout !== 'desktop' && splittable, toggle }
}
