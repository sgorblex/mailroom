import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { GONE_FOR_MS, noteGone, recentlyGone } from './gone-rows.ts'

describe('rows moved away', () => {
  it('stay hidden for a while, then are forgotten', () => {
    const client = new QueryClient()
    noteGone(client, new Set(), new Set(['a', 'b']), 1_000)
    expect(recentlyGone(client, 1_000 + GONE_FOR_MS - 1)).toEqual(new Set(['a', 'b']))
    expect(recentlyGone(client, 1_000 + GONE_FOR_MS)).toEqual(new Set())
  })

  it('are forgotten at once when shown again, and dated from when each went', () => {
    const client = new QueryClient()
    noteGone(client, new Set(), new Set(['a']), 0)
    noteGone(client, new Set(['a']), new Set(['a', 'b']), GONE_FOR_MS / 2)
    noteGone(client, new Set(['a', 'b']), new Set(['b']), GONE_FOR_MS / 2)
    expect(recentlyGone(client, GONE_FOR_MS)).toEqual(new Set(['b']))
  })

  it('are kept per query client', () => {
    const one = new QueryClient()
    noteGone(one, new Set(), new Set(['a']), 0)
    expect(recentlyGone(new QueryClient(), 0)).toEqual(new Set())
  })
})
