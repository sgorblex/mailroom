import { useSearch } from '@tanstack/react-router'

import { useAppearance } from '@/auth/auth-context.ts'
import type { Appearance } from '@/api/auth.ts'

import { useCompose } from './compose-context.ts'
import { useMailLayout, type MailLayout } from './mail-layout.ts'
import { useTriage } from './triage-context.ts'

export type ReadingPanePosition = Appearance['reading_pane']

/**
 * Where the open message shows: the user's choice (`appearance.reading_pane`), on the right of the
 * list, below it or `off` (over the list, in its place), on the desktop `layout`; always on the
 * right in the split one. `fullView` is whether a message opens in place of the list, with Back:
 * when off, and always in the single layout whatever the choice.
 */
export function useReadingPane(): { position: ReadingPanePosition; layout: MailLayout; fullView: boolean } {
  const { reading_pane } = useAppearance().appearance
  const layout = useMailLayout()
  const position = layout === 'split' ? 'right' : reading_pane
  return { position, layout, fullView: layout === 'single' || position === 'off' }
}

/**
 * Whether `u` goes back to the list rather than marking unread: a message open in full view
 * (`fullView`), nothing selected, no composer over it. Mark unread then names no shortcut.
 */
export function uGoesBack(fullView: boolean, selected: number, message: string | undefined, composing: boolean): boolean {
  return fullView && selected === 0 && message !== undefined && !composing
}

/** `uGoesBack` for the mail screen as it is now. */
export function useUGoesBack(): boolean {
  const { fullView } = useReadingPane()
  const { message, thread } = useSearch({ from: '/mail' })
  const { selection } = useTriage()
  const { shown } = useCompose()
  return uGoesBack(fullView, selection.size, thread ?? message, shown)
}
