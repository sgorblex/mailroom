import { afterEach, describe, expect, it, vi } from 'vitest'

import { ServerReads } from './server-reads.ts'

/** A server whose answers the test gives, by the order the requests reached it. */
function server(): { read: (name: string) => (signal: AbortSignal) => Promise<string>; got: string[]; answer: (at: number) => Promise<void> } {
  const got: string[] = []
  const answers: (() => void)[] = []
  return {
    got,
    read: (name) => (signal) =>
      new Promise((resolve, reject) => {
        got.push(name)
        answers.push(() => {
          resolve(name)
        })
        signal.addEventListener('abort', () => {
          reject(new Error('cut'))
        })
      }),
    answer: async (at) => {
      answers[at]?.()
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

const live = (): AbortSignal => new AbortController().signal

describe('ServerReads', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends only the last of a burst of reads that each drop the one before', async () => {
    const { read, got, answer } = server()
    const reads = new ServerReads(2)
    const outcomes: Promise<string>[] = []
    let before: AbortController | undefined
    for (const name of ['1', '2', '3', '4', '5', '6']) {
      before?.abort()
      before = new AbortController()
      outcomes.push(reads.run('list', read(name), before.signal).catch(() => 'dropped'))
    }
    expect(got).toEqual(['1', '2'])
    await answer(0)
    expect(got).toEqual(['1', '2', '6'])
    await answer(2)
    expect(await Promise.all(outcomes)).toEqual(['dropped', 'dropped', 'dropped', 'dropped', 'dropped', '6'])
  })

  it('holds back by key and in all, in the order asked', async () => {
    const { read, got, answer } = server()
    const reads = new ServerReads(1, 2)
    const all = ['a', 'a', 'b', 'c'].map((key, at) => reads.run(key, read(`${key}${String(at)}`), live()))
    expect(got).toEqual(['a0', 'b2'])
    await answer(0)
    expect(got).toEqual(['a0', 'b2', 'a1'])
    await answer(1)
    expect(got).toEqual(['a0', 'b2', 'a1', 'c3'])
    await answer(2)
    await answer(3)
    expect(await Promise.all(all)).toEqual(['a0', 'a1', 'b2', 'c3'])
  })

  it('goes on after a read that fails', async () => {
    const reads = new ServerReads(1, 1)
    const failed = reads.run('a', () => Promise.reject(new Error('no')), live())
    const next = reads.run('b', () => Promise.resolve('b'), live())
    await expect(failed).rejects.toThrow('no')
    await expect(next).resolves.toBe('b')
  })

  it('gives up on a dropped read the server never answers', async () => {
    vi.useFakeTimers()
    const { read, got } = server()
    const reads = new ServerReads(1)
    const controller = new AbortController()
    const first = reads.run('a', read('1'), controller.signal).catch(() => 'dropped')
    void reads.run('a', read('2'), live())
    controller.abort()
    expect(await first).toBe('dropped')
    expect(got).toEqual(['1'])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(got).toEqual(['1', '2'])
  })
})
