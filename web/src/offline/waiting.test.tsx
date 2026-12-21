import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dropFakeCaches, fakeCaches, type FakeCacheStorage } from '@/test/fake-caches.ts'

import { OFFLINE_META } from './config.ts'
import { QUEUE_CHANGED, QUEUE_PATH, type QueuedAction } from './queue.ts'
import { onDropped, useWaitingRefs } from './waiting.ts'

let storage: FakeCacheStorage
let worker: EventTarget

async function keepQueue(queue: QueuedAction[]): Promise<void> {
  await (await storage.open(OFFLINE_META)).put(QUEUE_PATH, new Response(JSON.stringify(queue)))
}

function workerSays(sent: number, dropped: { route: 'trash'; count: number; code: string }[] = []): void {
  worker.dispatchEvent(new MessageEvent('message', { data: { type: QUEUE_CHANGED, sent, dropped } }))
}

beforeEach(() => {
  storage = fakeCaches()
  worker = new EventTarget()
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true })
})

afterEach(() => {
  dropFakeCaches()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('the messages actions done offline wait on', () => {
  it('are read from the queue, and again as the worker says it changed', async () => {
    await keepQueue([{ id: '1', at: 1, route: 'trash', path: '/api/v1/mail/messages/trash', body: { refs: ['a', 'b'] }, refs: ['a', 'b'] }])
    const { result } = renderHook(() => useWaitingRefs())
    await waitFor(() => {
      expect([...result.current]).toEqual(['a', 'b'])
    })
    await keepQueue([])
    act(() => {
      workerSays(1)
    })
    await waitFor(() => {
      expect(result.current.size).toBe(0)
    })
  })

  it('are read for the first row to show them, though the screen followed the worker before', async () => {
    const stop = onDropped(vi.fn())
    await keepQueue([{ id: '1', at: 1, route: 'trash', path: '/api/v1/mail/messages/trash', body: { refs: ['a'] }, refs: ['a'] }])
    const { result } = renderHook(() => useWaitingRefs())
    await waitFor(() => {
      expect([...result.current]).toEqual(['a'])
    })
    stop()
  })

  it('tell what the server refused as the queue was sent', () => {
    const listener = vi.fn()
    const stop = onDropped(listener)
    workerSays(1, [{ route: 'trash', count: 1, code: 'not_found' }])
    workerSays(1)
    stop()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith([{ route: 'trash', count: 1, code: 'not_found' }])
  })
})
