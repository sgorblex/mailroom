import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TOUCH_QUERY } from '@/lib/media-query.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'

import { AppCards, CARD_AFTER_MS } from './app-cards.tsx'
import { captureInstallPrompt } from './install-prompt.ts'

const DAY_MS = 24 * 60 * 60_000
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1'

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
  const { unmount } = render(<AppCards />)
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
    render(<AppCards />)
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
