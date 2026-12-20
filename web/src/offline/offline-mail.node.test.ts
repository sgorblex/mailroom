import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { current, resetConnection, serverReached } from '@/lib/connection.ts'

import { dropFakeCaches, fakeCaches, type FakeCacheStorage } from '@/test/fake-caches.ts'

import { OFFLINE_CACHE, parseConfig, REACHED, readConfig, UNSEEN_MS, unseenTooLong } from './config.ts'
import { changeConfig, followSignedIn, followWorker, SEEN_EVERY_MS, turnOn, wipeKeptMail } from './offline-mail.ts'

let storage: FakeCacheStorage

beforeEach(() => {
  storage = fakeCaches()
})

afterEach(() => {
  dropFakeCaches()
})

const NOW = 1_800_000_000_000

async function keepSomething(): Promise<void> {
  await (await storage.open(OFFLINE_CACHE)).put('/api/v1/mail/views', new Response('[]'))
}

describe('the offline config', () => {
  it('is off until turned on, then kept for the user', async () => {
    expect(await readConfig()).toBeNull()
    await turnOn('ada', NOW)
    expect(await readConfig()).toEqual({ user: 'ada', folders: {}, since: NOW, seenAt: NOW, syncedAt: null })
  })

  it('reads nothing that is not one', () => {
    expect(parseConfig({ user: 'ada' })).toBeNull()
    expect(parseConfig({ user: 'ada', folders: { 1: [3] }, since: 1, seenAt: 1, syncedAt: null })).toBeNull()
    expect(parseConfig('ada')).toBeNull()
  })

  it('is wiped with what was kept', async () => {
    await turnOn('ada', NOW)
    await keepSomething()
    await wipeKeptMail()
    expect(await readConfig()).toBeNull()
    expect(await storage.has(OFFLINE_CACHE)).toBe(false)
  })

  it('loses no change made before the one before it was written, and writes none once wiped', async () => {
    await turnOn('ada', NOW)
    const work = changeConfig((config) => ({ ...config, folders: { 1: [...(config.folders[1] ?? []), 'Work'] } }))
    const news = changeConfig((config) => ({ ...config, folders: { 1: [...(config.folders[1] ?? []), 'News'] } }))
    await Promise.all([work, news])
    expect((await readConfig())?.folders).toEqual({ 1: ['Work', 'News'] })
    await Promise.all([wipeKeptMail(), changeConfig((config) => ({ ...config, syncedAt: NOW }))])
    expect(await readConfig()).toBeNull()
  })

  it('counts a device unseen for 30 days as too long', () => {
    const config = { user: 'ada', folders: {}, since: NOW, seenAt: NOW, syncedAt: null }
    expect(unseenTooLong(config, NOW + UNSEEN_MS)).toBe(false)
    expect(unseenTooLong(config, NOW + UNSEEN_MS + 1)).toBe(true)
  })
})

describe('followSignedIn', () => {
  it('wipes everything kept once signed out', async () => {
    await turnOn('ada', NOW)
    await keepSomething()
    await followSignedIn(null, true, NOW)
    expect(await readConfig()).toBeNull()
    expect(await storage.has(OFFLINE_CACHE)).toBe(false)
  })

  it('wipes another user’s mail as someone else signs in', async () => {
    await turnOn('ada', NOW)
    await keepSomething()
    await followSignedIn('grace', true, NOW)
    expect(await readConfig()).toBeNull()
  })

  it('notes the server answering the user, at most every hour', async () => {
    await turnOn('ada', NOW)
    await followSignedIn('ada', true, NOW + SEEN_EVERY_MS - 1)
    expect((await readConfig())?.seenAt).toBe(NOW)
    await followSignedIn('ada', true, NOW + SEEN_EVERY_MS)
    expect((await readConfig())?.seenAt).toBe(NOW + SEEN_EVERY_MS)
  })

  it('notes nothing while offline', async () => {
    await turnOn('ada', NOW)
    await changeConfig((config) => ({ ...config, folders: { 1: ['Work'] } }))
    await followSignedIn('ada', false, NOW + 2 * SEEN_EVERY_MS)
    expect(await readConfig()).toEqual({ user: 'ada', folders: { 1: ['Work'] }, since: NOW, seenAt: NOW, syncedAt: null })
  })

  it('wipes what was kept on sign-out even when its config is gone', async () => {
    await keepSomething()
    await followSignedIn(null, true, NOW)
    expect(await storage.keys()).toEqual([])
  })
})

describe('followWorker', () => {
  let worker: EventTarget
  let stop: () => void

  beforeEach(() => {
    worker = new EventTarget()
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: worker })
    stop = followWorker()
  })

  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
    resetConnection()
  })

  const tell = (ok: boolean): void => {
    worker.dispatchEvent(new MessageEvent('message', { data: { type: REACHED, ok } }))
  }

  it('takes the worker’s word that the server answered behind a kept answer', () => {
    tell(true)
    expect(serverReached()).toBe(true)
    expect(current() === 'offline').toBe(false)
  })

  it('says the page is offline on its word that the server was not reached, until it is', () => {
    tell(false)
    expect(current() === 'offline').toBe(true)
    tell(true)
    expect(current() === 'offline').toBe(false)
    // A late word of a read sent before says nothing of the connection since.
    tell(false)
    expect(current() === 'offline').toBe(false)
  })
})
