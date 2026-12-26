import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiRequestError } from '@/api/http.ts'
import { TOUCH_QUERY } from '@/lib/media-query.ts'
import { pushWanted, turnPushOn } from '@/push/push.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { FakeNotification, stubNotification } from '@/test/fake-notification.ts'

import { AppCards, CARD_AFTER_MS } from './app-cards.tsx'
import { captureInstallPrompt } from './install-prompt.ts'

const DAY_MS = 24 * 60 * 60_000
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1'

const api = vi.hoisted(() => ({ getPushStatus: vi.fn(), addPushDevice: vi.fn() }))
vi.mock('@/api/push.ts', () => api)

const media = { touch: true, standalone: false }
let stopCapture: () => void

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(media, { touch: true, standalone: false })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === TOUCH_QUERY ? media.touch : query === '(display-mode: standalone)' && media.standalone,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  stopCapture = captureInstallPrompt()
})

afterEach(() => {
  stopCapture()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The browser offers to install the app; its question is answered `outcome`. */
function offer(outcome: 'accepted' | 'dismissed' = 'accepted'): { event: Event; prompt: ReturnType<typeof vi.fn> } {
  const prompt = vi.fn(() => Promise.resolve({ outcome }))
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt })
  act(() => {
    window.dispatchEvent(event)
  })
  return { event, prompt }
}

async function wait(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

/** Loads the app anew, and waits until its card would show. */
async function load(): Promise<() => void> {
  const { unmount } = render(<AppCards username="alice" mail />)
  await wait(CARD_AFTER_MS)
  return unmount
}

const installCard = (): HTMLElement | null => screen.queryByRole('region', { name: 'Install Mailroom on this device' })
const press = async (name: string): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name }))
  await wait(0)
}

describe('the install card', () => {
  it("asks the browser from its button, in place of the browser's own bar", async () => {
    const { event, prompt } = offer()
    expect(event.defaultPrevented).toBe(true)
    render(<AppCards username="alice" mail />)
    expect(installCard()).toBeNull()
    await wait(CARD_AFTER_MS)
    expect(installCard()).toBeInTheDocument()
    await press('Install')
    expect(prompt).toHaveBeenCalledOnce()
    expect(installCard()).toBeNull()
  })

  it('shows when the browser offers later, and goes once the app is installed some other way', async () => {
    await load()
    expect(installCard()).toBeNull()
    offer()
    expect(installCard()).toBeInTheDocument()
    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(installCard()).toBeNull()
  })

  it('comes back 30 days after Not now, and never after the third', async () => {
    offer()
    for (const time of [1, 2, 3]) {
      const leave = await load()
      expect(installCard(), `time ${String(time)}`).toBeInTheDocument()
      await press('Not now')
      expect(installCard()).toBeNull()
      leave()

      await wait(29 * DAY_MS)
      const leaveEarly = await load()
      expect(installCard()).toBeNull()
      leaveEarly()
      await wait(DAY_MS)
    }
    await wait(365 * DAY_MS)
    await load()
    expect(installCard()).toBeNull()
  })

  it("takes a refusal of the browser's question as Not now", async () => {
    offer('dismissed')
    const leave = await load()
    await press('Install')
    expect(installCard()).toBeNull()
    leave()
    offer()
    await load()
    expect(installCard()).toBeNull()
  })

  it('gives the steps on an iPhone, but not in the installed app', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE)
    const leave = await load()
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      "Tap Share, in the browser's bar or its ••• menu.",
      'Choose Add to Home Screen.',
    ])
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull()
    vi.useRealTimers()
    await expectNoAxeViolations()
    leave()

    vi.useFakeTimers()
    media.standalone = true
    await load()
    expect(installCard()).toBeNull()
  })

  it('does not show on a computer', async () => {
    media.touch = false
    offer()
    await load()
    expect(installCard()).toBeNull()
  })
})

describe('the push card', () => {
  const manager = {
    getSubscription: vi.fn(() => Promise.resolve<object | null>(null)),
    subscribe: vi.fn(() => Promise.resolve({ toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }) })),
  }

  beforeEach(() => {
    media.touch = false
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('PushManager', () => undefined)
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: () => Promise.resolve({ pushManager: manager }) },
    })
    stubNotification('default')
    manager.getSubscription.mockResolvedValue(null)
    api.getPushStatus.mockResolvedValue({ available: true, reason: null, public_key: 'BEEF' })
    api.addPushDevice.mockResolvedValue({ id: 1, label: 'Chrome on Linux', hide_content: false })
  })

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker')
    vi.clearAllMocks()
  })

  const pushCard = (): HTMLElement | null => screen.queryByRole('region', { name: 'Get new-mail notifications on this device' })

  it('turns push on as the settings do, asking the permission from the tap alone', async () => {
    await load()
    expect(pushCard()).toBeInTheDocument()
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    await press('Turn on')
    expect(api.addPushDevice).toHaveBeenCalledOnce()
    expect(pushWanted('alice')).toBe(true)
    expect(pushCard()).toBeNull()
  })

  it('goes once push is turned on in the settings', async () => {
    await load()
    expect(pushCard()).toBeInTheDocument()
    await act(() => turnPushOn('alice'))
    expect(pushCard()).toBeNull()
  })

  it('is not shown again after Not now', async () => {
    const leave = await load()
    await press('Not now')
    expect(pushCard()).toBeNull()
    leave()
    await load()
    expect(pushCard()).toBeNull()
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })

  it("is answered by a refusal of the browser's question", async () => {
    stubNotification('default', 'default')
    const leave = await load()
    await press('Turn on')
    expect(pushCard()).toBeNull()
    expect(pushWanted('alice')).toBe(false)
    leave()
    await load()
    expect(pushCard()).toBeNull()
  })

  it('says why push could not be turned on, and can be tried again', async () => {
    api.addPushDevice.mockRejectedValueOnce(new ApiRequestError(400, { detail: { code: 'push_service_unknown', message: 'No' } }, 'No'))
    await load()
    await press('Turn on')
    expect(screen.getByRole('alert')).toHaveTextContent("This browser's push service is not one this server sends to")
    expect(pushWanted('alice')).toBe(false)
    await press('Turn on')
    expect(pushCard()).toBeNull()
    expect(pushWanted('alice')).toBe(true)
  })

  it.each([
    ['the permission was answered already', () => stubNotification('granted')],
    ['this browser is subscribed', () => manager.getSubscription.mockResolvedValue({})],
    ['the instance does not push', () => api.getPushStatus.mockResolvedValue({ available: false, reason: 'secrets_key_missing', public_key: null })],
    ['the server cannot be asked', () => api.getPushStatus.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('does not show when %s', async (_, arrange) => {
    arrange()
    await load()
    expect(pushCard()).toBeNull()
  })

  it('waits for a later load while the install card is due', async () => {
    media.touch = true
    offer()
    const leave = await load()
    expect(installCard()).toBeInTheDocument()
    expect(pushCard()).toBeNull()
    await press('Not now')
    expect(pushCard()).toBeNull()
    leave()
    await load()
    expect(installCard()).toBeNull()
    expect(pushCard()).toBeInTheDocument()
  })

  it('keeps its place when the browser offers to install meanwhile', async () => {
    media.touch = true
    await load()
    offer()
    expect(pushCard()).toBeInTheDocument()
    expect(installCard()).toBeNull()
  })
})
