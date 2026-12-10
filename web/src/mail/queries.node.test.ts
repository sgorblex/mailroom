import { QueryObserver } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { createQueryClient } from '@/lib/query-client.ts'

import { firstPageQuery, messagesKey } from './queries.ts'

describe('firstPageQuery', () => {
  it('reads a list invalidated again and again at most twice at once, and shows the last read', async () => {
    const client = createQueryClient()
    const answers: (() => void)[] = []
    const load = (): Promise<number> =>
      new Promise((resolve) => {
        const at = answers.length + 1
        answers.push(() => {
          resolve(at)
        })
      })
    const observer = new QueryObserver(client, firstPageQuery('view:all_inboxes', load))
    const stop = observer.subscribe(() => undefined)
    await expect.poll(() => answers.length).toBe(1)
    answers[0]?.()
    await expect.poll(() => observer.getCurrentResult().data).toBe(1)
    // Each reads it again, dropping the read before.
    for (let i = 0; i < 6; i += 1) {
      void client.invalidateQueries({ queryKey: messagesKey('view:all_inboxes', null) })
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(answers).toHaveLength(3)
    answers[1]?.()
    await expect.poll(() => answers.length).toBe(4)
    answers[3]?.()
    await expect.poll(() => observer.getCurrentResult().data).toBe(4)
    stop()
    client.clear()
  })
})
