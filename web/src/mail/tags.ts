import type { Tag } from '@/api/tags.ts'

/** As `POST /messages/tag` takes them: `MAX_REFS`. */
const BATCH = 50

/** The user's tags `ids` names, in the user's order; an id no longer theirs is left out. */
export function tagsNamed(tags: readonly Tag[], ids: readonly number[]): Tag[] {
  return tags.filter((tag) => ids.includes(tag.id))
}

/** Whether every message holds a tag, some do, or none. */
export type Held = 'all' | 'some' | 'none'

/** How many of `held` (each message's tags) hold each tag. */
export function heldBy(tags: readonly Tag[], held: readonly (readonly number[])[]): Map<number, Held> {
  const count = (id: number): number => held.filter((ids) => ids.includes(id)).length
  return new Map(
    tags.map((tag) => {
      const n = count(tag.id)
      return [tag.id, n === 0 ? 'none' : n === held.length ? 'all' : 'some']
    }),
  )
}

/** What the picker's choice changes: the tags ticked that not all held, and those cleared that some held. */
export function tagChange(before: ReadonlyMap<number, Held>, after: ReadonlyMap<number, Held>): { add: number[]; remove: number[] } {
  const add: number[] = []
  const remove: number[] = []
  for (const [id, now] of after) {
    const was = before.get(id) ?? 'none'
    if (now === 'all' && was !== 'all') {
      add.push(id)
    } else if (now === 'none' && was !== 'none') {
      remove.push(id)
    }
  }
  return { add, remove }
}

/** One request's worth of a change: the same tags added and taken off `refs`. */
export interface Change {
  refs: string[]
  add: number[]
  remove: number[]
}

/** `ids` in the user's order of `tags`. */
export function ordered(tags: readonly Tag[], ids: ReadonlySet<number>): number[] {
  return tags.filter((tag) => ids.has(tag.id)).map((tag) => tag.id)
}

/** `items` in requests of at most `BATCH`. */
export function batches<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  for (let start = 0; start < items.length; start += BATCH) {
    out.push(items.slice(start, start + BATCH))
  }
  return out
}

/**
 * What sets back `add` and `remove` done on messages that held `before` each: per message, what the
 * change really added comes off and what it took off goes back, messages alike in one request.
 */
export function undoChanges(before: ReadonlyMap<string, readonly number[]>, add: readonly number[], remove: readonly number[]): Change[] {
  const changes = new Map<string, Change>()
  for (const [ref, held] of before) {
    const back = remove.filter((id) => held.includes(id))
    const off = add.filter((id) => !held.includes(id))
    if (back.length === 0 && off.length === 0) {
      continue
    }
    const key = JSON.stringify([back, off])
    const change = changes.get(key) ?? { refs: [], add: back, remove: off }
    change.refs.push(ref)
    changes.set(key, change)
  }
  return [...changes.values()]
}
