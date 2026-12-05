import { createContext, useContext, type ReactNode } from 'react'

/**
 * The way back to the list while a message takes the list's place (a phone, or the reading pane
 * off): the mail screen gives it, the message view shows it beside the subject, so it takes no
 * row of its own. `null` beside the list.
 */
export const ReadingBack = createContext<ReactNode>(null)

export function useReadingBack(): ReactNode {
  return useContext(ReadingBack)
}
