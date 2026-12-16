import { describe, expect, it } from 'vitest'

import type { Tag } from '@/api/tags.ts'

import { heldBy, tagChange, tagsNamed, undoChanges } from './tags.ts'

const tag = (id: number, name: string): Tag => ({ id, name, colour: 'blue', keyword: name.toLowerCase(), position: id })
const TAGS = [tag(1, 'Work'), tag(2, 'Travel'), tag(3, 'Later')]

describe('tags', () => {
  it('names the ids in the user order, leaving out one no longer theirs', () => {
    expect(tagsNamed(TAGS, [3, 9, 1]).map((each) => each.name)).toEqual(['Work', 'Later'])
  })

  it('says which tags every message holds, some, or none', () => {
    expect(heldBy(TAGS, [[1, 2], [1]])).toEqual(
      new Map([
        [1, 'all'],
        [2, 'some'],
        [3, 'none'],
      ]),
    )
  })

  it('adds what was ticked and takes off what was cleared, leaving a mixed tag left mixed', () => {
    const before = heldBy(TAGS, [[1, 2], [1]])
    const after = new Map(before).set(1, 'none').set(3, 'all')
    expect(tagChange(before, after)).toEqual({ add: [3], remove: [1] })
    expect(tagChange(before, new Map(before).set(2, 'all'))).toEqual({ add: [2], remove: [] })
  })

  it('undoes only what the change did to each message', () => {
    const before = new Map<string, readonly number[]>([
      ['a', [1]],
      ['b', []],
      ['c', [1, 2]],
    ])
    // Adding 1 and taking off 2: a already held 1, c held both.
    expect(undoChanges(before, [1], [2])).toEqual([
      { refs: ['b'], add: [], remove: [1] },
      { refs: ['c'], add: [2], remove: [] },
    ])
  })
})
