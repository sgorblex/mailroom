import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PushDevice } from '@/api/push.ts'
import { stubNotification } from '@/test/fake-notification.ts'

import { ApiRequestError } from '@/api/http.ts'

import {
  currentSubscription,
  dropSubscriptionHere,
  keyBytes,
  needsHomeScreen,
  onPushChange,
  PushError,
  pushHere,
  pushSupported,
  pushWanted,
  refreshSubscription,
  rememberChoices,
  rememberedChoices,
  resubscribeIfWanted,
  setPushWanted,
  subscribe,
  unsubscribe,
} from './push.ts'
import { listenToServiceWorker, registerServiceWorker, setShownPlace } from './service-worker.ts'

const api = vi.hoisted(() => ({
  getPushStatus: vi.fn(),
  listPushDevices: vi.fn(),
  addPushDevice: vi.fn(),
  removePushDevice: vi.fn(),
}))
vi.mock('@/api/push.ts', () => api)

/** A VAPID public key as the server gives it (base64url of 65 octets), and another. */
const KEY = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const OTHER_KEY = 'BP____________________________________________________________________________________8'

function device(fields: Partial<PushDevice> = {}): PushDevice {
  return {
    id: 4,
    label: 'Firefox on Linux',
    current: true,
    signed_in: true,
    service: 'mozilla',
    hide_content: false,
    created_at: '2026-11-26T10:00:00Z',
    last_ok_at: null,
    last_error: null,
    last_error_at: null,
    ...fields,
  }
}

class FakeSubscription {
  readonly options: { applicationServerKey: ArrayBuffer | null }
  readonly endpoint: string
  unsubscribe = vi.fn(() => {
    manager.subscription = null
    return Promise.resolve(true)
  })

  constructor(key: string, endpoint = 'https://updates.push.services.mozilla.com/wpush/v2/abc') {
    this.options = { applicationServerKey: keyBytes(key).buffer }
    this.endpoint = endpoint
  }

  toJSON(): PushSubscriptionJSON {
    return { endpoint: this.endpoint, keys: { p256dh: 'p256dh-of-the-browser', auth: 'auth-secret' } }
  }
}

const manager = {
  subscription: null as FakeSubscription | null,
  getSubscription: vi.fn(() => Promise.resolve(manager.subscription)),
  subscribe: vi.fn((options: PushSubscriptionOptionsInit) => {
    const key = options.applicationServerKey as Uint8Array
    manager.subscription = new FakeSubscription(btoa(String.fromCharCode(...key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), 'https://updates.push.services.mozilla.com/wpush/v2/new')
    return Promise.resolve(manager.subscription)
  }),
}

const container = Object.assign(new EventTarget(), {
  register: vi.fn<(url: string, options?: RegistrationOptions) => Promise<{ pushManager: typeof manager }>>(() =>
    Promise.resolve({ pushManager: manager }),
  ),
  getRegistration: vi.fn(() => Promise.resolve<{ pushManager: typeof manager } | undefined>({ pushManager: manager })),
  startMessages: vi.fn(),
})

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PushManager', function PushManager() {
    return undefined
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  stubNotification('granted')
  manager.subscription = null
  api.getPushStatus.mockResolvedValue({ available: true, reason: null, public_key: KEY })
  api.listPushDevices.mockResolvedValue([device()])
  api.addPushDevice.mockImplementation(() => Promise.resolve(device()))
  api.removePushDevice.mockResolvedValue(null)
})

afterEach(() => {
  window.localStorage.clear()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('push subscription', () => {
  it("subscribes with the instance's key and keeps the subscription as a device", async () => {
    const changes = vi.fn()
    const stop = onPushChange(changes)
    await expect(subscribe({ label: 'Phone' })).resolves.toEqual(device())
    expect(manager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: keyBytes(KEY) })
    expect(api.addPushDevice).toHaveBeenCalledWith({
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/new',
      keys: { p256dh: 'p256dh-of-the-browser', auth: 'auth-secret' },
      application_server_key: KEY,
      label: 'Phone',
    })
    expect(changes).toHaveBeenCalledOnce()
    stop()
  })

  it('asks the permission when not yet answered, and stops at a refusal', async () => {
    const fake = stubNotification('default', 'denied')
    await expect(subscribe()).rejects.toEqual(new PushError('denied'))
    expect(fake.requestPermission).toHaveBeenCalledOnce()
    expect(manager.subscribe).not.toHaveBeenCalled()
  })

  it('refuses where the instance does not push, or the browser cannot', async () => {
    api.getPushStatus.mockResolvedValue({ available: false, reason: 'secrets_key_missing', public_key: null })
    await expect(subscribe()).rejects.toMatchObject({ reason: 'unavailable' })
    vi.stubGlobal('PushManager', undefined)
    expect(pushSupported()).toBe(false)
    await expect(subscribe()).rejects.toMatchObject({ reason: 'unsupported' })
    await expect(currentSubscription()).resolves.toBeNull()
  })

  it('keeps a subscription made with the same key, and replaces one made with another', async () => {
    const same = new FakeSubscription(KEY)
    manager.subscription = same
    await subscribe()
    expect(manager.subscribe).not.toHaveBeenCalled()
    expect(api.addPushDevice).toHaveBeenLastCalledWith(expect.objectContaining({ endpoint: same.endpoint }))

    const old = new FakeSubscription(OTHER_KEY)
    manager.subscription = old
    await subscribe()
    expect(old.unsubscribe).toHaveBeenCalledOnce()
    expect(manager.subscribe).toHaveBeenCalledOnce()
  })

  it('subscribes again when the key changed meanwhile, once', async () => {
    const replaced = new ApiRequestError(409, { detail: { code: 'push_key_changed', message: 'x' } }, 'x')
    api.addPushDevice.mockRejectedValueOnce(replaced)
    api.getPushStatus.mockResolvedValueOnce({ available: true, reason: null, public_key: OTHER_KEY })
    api.getPushStatus.mockResolvedValueOnce({ available: true, reason: null, public_key: KEY })
    await subscribe()
    expect(manager.subscribe).toHaveBeenCalledTimes(2)
    expect(api.addPushDevice.mock.calls.map(([sent]) => (sent as { application_server_key: string }).application_server_key)).toEqual([OTHER_KEY, KEY])

    api.addPushDevice.mockRejectedValue(replaced)
    await expect(subscribe()).rejects.toBe(replaced)
  })

  it('subscribes again on its own only when the key changed, never without the permission', async () => {
    setPushWanted('ada', true)
    manager.subscription = new FakeSubscription(KEY)
    await refreshSubscription('ada')
    expect(api.addPushDevice).not.toHaveBeenCalled()

    const old = new FakeSubscription(OTHER_KEY)
    manager.subscription = old
    await refreshSubscription('ada')
    expect(old.unsubscribe).toHaveBeenCalledOnce()
    expect(api.addPushDevice).toHaveBeenCalledOnce()

    stubNotification('default')
    manager.subscription = new FakeSubscription(OTHER_KEY)
    await refreshSubscription('ada')
    expect(api.addPushDevice).toHaveBeenCalledOnce()
    expect(stubNotification('default').requestPermission).not.toHaveBeenCalled()
    setPushWanted('ada', false)
  })

  it('drops a subscription the signed-in user did not turn on here, never keeping it for them', async () => {
    setPushWanted('ada', true)
    expect([pushWanted('ada'), pushWanted('bob')]).toEqual([true, false])
    const left = new FakeSubscription(OTHER_KEY)
    manager.subscription = left
    await refreshSubscription('bob')
    expect(left.unsubscribe).toHaveBeenCalledOnce()
    expect(api.addPushDevice).not.toHaveBeenCalled()
    setPushWanted('ada', false)
    expect(pushWanted('ada')).toBe(false)
  })

  it("unsubscribes: the server forgets this browser's device, the browser its subscription", async () => {
    const held = new FakeSubscription(KEY)
    manager.subscription = held
    api.listPushDevices.mockResolvedValue([device({ id: 2, current: false }), device({ id: 9 })])
    await unsubscribe()
    expect(api.removePushDevice).toHaveBeenCalledWith(9)
    expect(held.unsubscribe).toHaveBeenCalledOnce()
  })

  it("is active only with a subscription on the instance's key that the server keeps as this session's", async () => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 61_000))
    expect(await pushHere()).toEqual({ active: false, hideContent: false })
    manager.subscription = new FakeSubscription(KEY)
    expect(await pushHere()).toEqual({ active: true, hideContent: false })
    manager.subscription = new FakeSubscription(OTHER_KEY)
    expect((await pushHere()).active).toBe(false)
    manager.subscription = new FakeSubscription(KEY)
    api.listPushDevices.mockResolvedValue([device({ current: false })])
    expect((await pushHere()).active).toBe(false)
    // Signed out there: the page notifies, hiding content as the device says.
    api.listPushDevices.mockResolvedValue([device({ signed_in: false, hide_content: true })])
    expect(await pushHere()).toEqual({ active: false, hideContent: true })
  })

  it('keeps its answer a minute, or until this browser subscribes or unsubscribes', async () => {
    let now = 1_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    expect((await pushHere()).active).toBe(false)
    manager.subscription = new FakeSubscription(KEY)
    expect((await pushHere()).active).toBe(false)
    now += 61_000
    expect((await pushHere()).active).toBe(true)
    await unsubscribe()
    expect((await pushHere()).active).toBe(false)
    await subscribe()
    expect((await pushHere()).active).toBe(true)
  })

  it('keeps no failed check, which hides content as the device last said', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5_000_000_000)
    manager.subscription = new FakeSubscription(KEY)
    api.listPushDevices.mockResolvedValue([device({ hide_content: true })])
    await unsubscribe().catch(() => undefined)
    manager.subscription = new FakeSubscription(KEY)
    expect(await pushHere()).toEqual({ active: true, hideContent: true })
    await subscribe()
    api.listPushDevices.mockRejectedValueOnce(new Error('offline'))
    expect(await pushHere()).toEqual({ active: false, hideContent: true })
    expect(await pushHere()).toEqual({ active: true, hideContent: true })
  })
})

describe('push across sign-outs', () => {
  it('remembers per user who turned push on in this browser', () => {
    expect(pushWanted('alice')).toBe(false)
    setPushWanted('alice', true)
    setPushWanted('bob', true)
    setPushWanted('bob', false)
    expect(pushWanted('alice')).toBe(true)
    expect(pushWanted('bob')).toBe(false)
  })

  it('subscribes again without a prompt, as the device was, for a user who wanted push, once after a sign-out here', async () => {
    api.listPushDevices.mockResolvedValue([device({ current: false })])
    await expect(resubscribeIfWanted('alice')).resolves.toBe(false)
    expect(api.addPushDevice).not.toHaveBeenCalled()

    setPushWanted('alice', true, { hide_content: true, label: null })
    rememberChoices('alice', { label: 'Laptop' })
    manager.subscription = new FakeSubscription(KEY)
    await dropSubscriptionHere()
    await expect(resubscribeIfWanted('alice')).resolves.toBe(true)
    expect(api.addPushDevice).toHaveBeenCalledOnce()
    expect(api.addPushDevice).toHaveBeenCalledWith(expect.objectContaining({ hide_content: true, label: 'Laptop' }))

    // Still known: nothing to do.
    api.listPushDevices.mockResolvedValue([device()])
    await expect(resubscribeIfWanted('alice')).resolves.toBe(false)
    expect(api.addPushDevice).toHaveBeenCalledOnce()
  })

  it('takes a device removed elsewhere as push turned off here, never adding it back', async () => {
    setPushWanted('alice', true)
    const held = new FakeSubscription(KEY)
    manager.subscription = held
    api.listPushDevices.mockResolvedValue([device({ current: false })])
    await expect(resubscribeIfWanted('alice')).resolves.toBe(false)
    expect(api.addPushDevice).not.toHaveBeenCalled()
    expect(held.unsubscribe).toHaveBeenCalledOnce()
    expect(pushWanted('alice')).toBe(false)
    expect(rememberedChoices('alice')).toBeNull()
  })

  it('never prompts, nor subscribes without the permission granted', async () => {
    setPushWanted('alice', true)
    api.listPushDevices.mockResolvedValue([])
    for (const permission of ['default', 'denied'] as const) {
      const fake = stubNotification(permission, 'granted')
      await expect(resubscribeIfWanted('alice')).resolves.toBe(false)
      expect(fake.requestPermission).not.toHaveBeenCalled()
    }
    expect(manager.subscribe).not.toHaveBeenCalled()
    expect(api.addPushDevice).not.toHaveBeenCalled()
  })

  it("drops the browser's subscription at sign-out, keeping who wanted push", async () => {
    setPushWanted('alice', true)
    const held = new FakeSubscription(KEY)
    manager.subscription = held
    const changes = vi.fn()
    const stop = onPushChange(changes)
    await dropSubscriptionHere()
    expect(held.unsubscribe).toHaveBeenCalledOnce()
    // Nothing reads the devices while the session ends.
    expect(changes).not.toHaveBeenCalled()
    expect(api.removePushDevice).not.toHaveBeenCalled()
    expect(pushWanted('alice')).toBe(true)
    // Nothing held, or a failing browser: it still resolves.
    await dropSubscriptionHere()
    container.getRegistration.mockRejectedValueOnce(new Error('gone'))
    await expect(dropSubscriptionHere()).resolves.toBeUndefined()
    stop()
  })

  it('tells an iPhone or iPad in Safari to add the app to the Home Screen first', () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get')
    agent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    expect(needsHomeScreen()).toBe(true)
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', media: query }))
    expect(needsHomeScreen()).toBe(false)
    agent.mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/140.0')
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    expect(needsHomeScreen()).toBe(false)
    agent.mockRestore()
  })
})

describe('the service worker, from the page', () => {
  it("registers for the whole origin, staging's with its icon", async () => {
    await registerServiceWorker(false)
    await registerServiceWorker(true)
    expect(container.register.mock.calls).toEqual([
      ['/sw.js', { scope: '/' }],
      ['/sw.js?env=staging', { scope: '/' }],
    ])
  })

  it('leaves the app alone where there is no service worker, or it is refused', async () => {
    container.register.mockRejectedValueOnce(new DOMException('refused', 'SecurityError'))
    await expect(registerServiceWorker(false)).resolves.toBeNull()
    Reflect.deleteProperty(navigator, 'serviceWorker')
    await expect(registerServiceWorker(false)).resolves.toBeNull()
    expect(listenToServiceWorker(() => undefined)).toBeTypeOf('function')
  })

  it('tells the worker the folder it shows while focused, and opens the pages it names', () => {
    const navigate = vi.fn()
    const stop = listenToServiceWorker(navigate)
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    setShownPlace({ account: 3, folder: 'INBOX' })
    const ask = (): unknown => {
      const channel = new MessageChannel()
      const answer = vi.fn()
      channel.port1.postMessage = answer
      container.dispatchEvent(new MessageEvent('message', { data: { type: 'mailroom:shown?' }, ports: [channel.port1] }))
      return answer.mock.calls[0]?.[0]
    }
    expect(ask()).toEqual({ shown: { account: 3, folder: 'INBOX' } })
    focus.mockReturnValue(false)
    expect(ask()).toEqual({ shown: null })

    container.dispatchEvent(new MessageEvent('message', { data: { type: 'mailroom:open', url: '/mail?account=3&folder=INBOX' } }))
    container.dispatchEvent(new MessageEvent('message', { data: { type: 'mailroom:open', url: 'https://elsewhere.example/' } }))
    expect(navigate.mock.calls).toEqual([['/mail?account=3&folder=INBOX']])
    stop()
    setShownPlace(null)
  })
})
