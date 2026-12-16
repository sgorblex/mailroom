import { createContext, useContext } from 'react'

import type { Tag } from '@/api/tags.ts'

import type { Target } from './triage-context.ts'

/** A message or a row to tag: a row of a grouped list tags every message of its conversation. */
export type Tagged = Pick<Target, 'ref' | 'account_id' | 'conversation' | 'tags'>

/** Tagging messages with the user's tags (`docs/requirements/tags.md`). */
export interface Tagging {
  /** The user's tags, in their order; empty until read, or when they have none. */
  tags: readonly Tag[]
  /** The ids of the tags the message holds, with what this screen changed since it was read. */
  tagsOf: (message: Pick<Target, 'ref' | 'tags'>) => readonly number[]
  /** Opens the picker of tags on `messages`, which adds and takes off the ones the user ticks. */
  pick: (messages: readonly Tagged[]) => void
  /** Takes the tag `id` off the message (a chip's ×). */
  untag: (message: Tagged, id: number) => void
}

export const TagContext = createContext<Tagging | null>(null)

/** Tagging, inside the mail screen; else `undefined`. */
export function useTagging(): Tagging | undefined {
  return useContext(TagContext) ?? undefined
}
