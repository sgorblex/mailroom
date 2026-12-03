import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuth } from '@/auth/auth-context.ts'
import { AuthProvider } from '@/auth/auth-provider.tsx'
import { createQueryClient } from '@/lib/query-client.ts'
import { stubNotification } from '@/test/fake-notification.ts'

import { keyBytes, pushWanted, rememberedChoices, setPushWanted } from './push.ts'
import { ServiceWorkerSync } from './service-worker-sync.tsx'

const KEY = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const ALICE = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** What happened, in order: the API's paths with their methods, and the browser's unsubscribes. */
let events: string[] = []
/** The server keeps this session's device. */
let known = false
/** What the browser posted as its device. */
let posted: unknown[] = []

class FakeSubscription {
  readonly options = { applicationServerKey: keyBytes(KEY).buffer }
  unsubscribe = vi.fn(() => {
    events.push('browser unsubscribe')
    manager.subscription = null
    return Promise.resolve(true)
  })

  toJSON(): PushSubscriptionJSON {
    return { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p256dh', auth: 'auth' } }
  }
}

const manager = {
  subscription: null as FakeSubscription | null,
  getSubscription: vi.fn(() => Promise.resolve(manager.subscription)),
  subscribe: vi.fn(() => {
    manager.subscription = new FakeSubscription()
    return Promise.resolve(manager.subscription)
  }),
}

const container = Object.assign(new EventTarget(), {
  register: vi.fn(() => Promise.resolve({ pushManager: manager })),
  getRegistration: vi.fn(() => Promise.resolve({ pushManager: manager })),
  startMessages: vi.fn(),
})

function SignOut(): React.ReactElement {
  const { signOut } = useAuth()
  return (
    <button type="button" onClick={() => void signOut()}>
      Sign out
    </button>
  )
}

function renderApp(): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <ServiceWorkerSync navigate={() => undefined} />
        <SignOut />
      </AuthProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  events = []
  known = false
  posted = []
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PushManager', function PushManager() {
    return undefined
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  manager.subscription = null
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      events.push(`${method} ${path}`)
      switch (`${method} ${path}`) {
        case 'GET /api/v1/auth/me':
          return Promise.resolve(json(200, { user: ALICE, features: ['mail'] }))
        case 'GET /api/v1/version':
          return Promise.resolve(json(200, { version: '1', git_sha: 'x', git_branch: 'main', deploy_env: 'production' }))
        case 'GET /api/v1/me/push':
          return Promise.resolve(json(200, { available: true, reason: null, public_key: KEY }))
        case 'GET /api/v1/me/push/devices':
          return Promise.resolve(json(200, known ? [device()] : []))
        case 'POST /api/v1/me/push/devices':
          known = true
          posted.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
          return Promise.resolve(json(201, device()))
        case 'POST /api/v1/auth/logout':
          return Promise.resolve(new Response(null, { status: 204 }))
        default:
          return Promise.resolve(json(404, { detail: 'Not Found' }))
      }
    }),
  )
})

function device(): unknown {
  return {
    id: 3, label: 'Chrome on Linux', current: true, signed_in: true, service: 'google', hide_content: false,
    created_at: '2026-11-26T10:00:00Z', last_ok_at: null, last_error: null, last_error_at: null,
  }
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('ServiceWorkerSync', () => {
  it('subscribes again at sign-in, without a prompt and as it was, a browser where the user had turned push on', async () => {
    const fake = stubNotification('granted')
    setPushWanted('alice', true, { hide_content: true, label: null })
    window.localStorage.setItem('mailroom.push.dropped', '1')
    renderApp()
    await waitFor(() => {
      expect(events).toContain('POST /api/v1/me/push/devices')
    })
    expect(fake.requestPermission).not.toHaveBeenCalled()
    expect(container.register).toHaveBeenCalled()
    // After the registration was tried.
    expect(events.indexOf('GET /api/v1/version')).toBeLessThan(events.indexOf('POST /api/v1/me/push/devices'))
    expect(posted).toEqual([expect.objectContaining({ hide_content: true, application_server_key: KEY })])
    expect(window.localStorage.getItem('mailroom.push.dropped')).toBeNull()
  })

  it('leaves off a device removed from another device, at the next load', async () => {
    stubNotification('granted')
    setPushWanted('alice', true)
    manager.subscription = new FakeSubscription()
    renderApp()
    await waitFor(() => {
      expect(events).toContain('browser unsubscribe')
    })
    expect(events).not.toContain('POST /api/v1/me/push/devices')
    expect(pushWanted('alice')).toBe(false)
  })

  it.each([
    ['never turned it on here', 'granted', false],
    ['turned it on but the permission is no longer granted', 'default', true],
    ['turned it on but the permission is blocked', 'denied', true],
  ] as const)('subscribes nothing for a user who %s', async (_, permission, wanted) => {
    const fake = stubNotification(permission, 'granted')
    setPushWanted('alice', wanted)
    setPushWanted('bob', true)
    renderApp()
    await screen.findByRole('button', { name: 'Sign out' })
    await waitFor(() => {
      expect(container.register).toHaveBeenCalled()
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).not.toContain('POST /api/v1/me/push/devices')
    expect(manager.subscribe).not.toHaveBeenCalled()
    expect(fake.requestPermission).not.toHaveBeenCalled()
  })

  it("drops the browser's subscription before signing out, keeping the wish for the next sign-in", async () => {
    stubNotification('granted')
    setPushWanted('alice', true)
    known = true
    manager.subscription = new FakeSubscription()
    renderApp()
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => {
      expect(events).toContain('POST /api/v1/auth/logout')
    })
    expect(events.indexOf('browser unsubscribe')).toBeLessThan(events.indexOf('POST /api/v1/auth/logout'))
    expect(manager.subscription).toBeNull()
    expect(rememberedChoices('alice')).toEqual({ hide_content: false, label: null })
    expect(window.localStorage.getItem('mailroom.push.dropped')).toBe('1')
  })
})
