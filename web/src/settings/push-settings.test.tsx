import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { ApiRequestError } from '@/api/http.ts'
import type { PushDevice } from '@/api/push.ts'
import { keyBytes, pushWanted, rememberedChoices, setPushWanted } from '@/push/push.ts'
import { PUSH_TEST_TIMING } from '@/push/push-test.ts'
import { stubNotification } from '@/test/fake-notification.ts'
import { openRow } from '@/test/setting-rows.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { PushSettings } from './push-settings.tsx'

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const KEY = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/this-browser'

/** The server's devices: what the API mock lists and changes. */
const server = vi.hoisted(() => ({ devices: [] as PushDevice[], queuedAt: '2026-11-26T10:00:00.000Z' }))

function device(fields: Partial<PushDevice> = {}): PushDevice {
  return {
    id: 1,
    label: 'Chrome on Linux',
    current: true,
    signed_in: true,
    service: 'google',
    hide_content: false,
    created_at: '2026-11-25T10:00:00.000Z',
    last_ok_at: null,
    last_error: null,
    last_error_at: null,
    ...fields,
  }
}

const api = vi.hoisted(() => ({
  getPushStatus: vi.fn(),
  listPushDevices: vi.fn(() => Promise.resolve(server.devices.map((each) => ({ ...each })))),
  addPushDevice: vi.fn(),
  changePushDevice: vi.fn((id: number, change: { label?: string | null; hide_content?: boolean }) => {
    server.devices = server.devices.map((each) => (each.id === id ? { ...each, ...change } : each))
    const changed = server.devices.find((each) => each.id === id)
    return changed === undefined ? Promise.reject(new Error('no such device')) : Promise.resolve(changed)
  }),
  removePushDevice: vi.fn((id: number) => {
    server.devices = server.devices.filter((each) => each.id !== id)
    return Promise.resolve(null)
  }),
  testPushDevice: vi.fn((id: number) => Promise.resolve({ job_id: 1, device_id: id, queued_at: server.queuedAt })),
}))
vi.mock('@/api/push.ts', () => api)

class FakeSubscription {
  readonly options = { applicationServerKey: keyBytes(KEY).buffer }
  readonly endpoint = ENDPOINT
  unsubscribe = vi.fn(() => {
    manager.subscription = null
    return Promise.resolve(true)
  })

  toJSON(): PushSubscriptionJSON {
    return { endpoint: this.endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }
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
  getRegistration: vi.fn(() => Promise.resolve<{ pushManager: typeof manager } | undefined>({ pushManager: manager })),
})

const timing = { ...PUSH_TEST_TIMING }

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('PushManager', function PushManager() {
    return undefined
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  stubNotification('granted')
  manager.subscription = null
  server.devices = []
  server.queuedAt = '2026-11-26T10:00:00.000Z'
  api.getPushStatus.mockResolvedValue({ available: true, reason: null, public_key: KEY })
  api.addPushDevice.mockImplementation(() => {
    const added = device({ id: 9, label: 'Chrome on Linux' })
    server.devices = [added, ...server.devices.filter((each) => !each.current)]
    return Promise.resolve(added)
  })
  // Polls without waiting: a test's answer is in the list at its first read, or never.
  Object.assign(PUSH_TEST_TIMING, { everyMs: 1, forMs: 5 })
})

afterEach(() => {
  Object.assign(PUSH_TEST_TIMING, timing)
  Reflect.deleteProperty(navigator, 'serviceWorker')
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** This browser on, as the server and the browser both keep it. */
function pushOn(fields: Partial<PushDevice> = {}): void {
  manager.subscription = new FakeSubscription()
  server.devices = [device(fields)]
}

/** As the Notifications section holds it: the permission read again once the switch asked it. */
function Settings(): React.ReactElement {
  const read = (): NotificationPermission | null => (typeof Notification === 'undefined' ? null : Notification.permission)
  const [permission, setPermission] = useState(read)
  return (
    <PushSettings
      permission={permission}
      onPermission={() => {
        setPermission(read())
      }}
    />
  )
}

const pushSwitch = (): Promise<HTMLElement> => screen.findByRole('switch', { name: 'Push notifications on this device' })
const deviceList = (): Promise<HTMLElement> => screen.findByRole('list', { name: 'Devices with push' })

describe('PushSettings', () => {
  it('turns push on with the permission granted, remembering it for a sign-in again, then off', async () => {
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const toggle = await pushSwitch()
    await waitFor(() => {
      expect(toggle).toBeEnabled()
    })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('No device gets push notifications yet.')).toBeInTheDocument()

    await userEvent.click(toggle)
    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })
    expect(manager.subscribe).toHaveBeenCalledOnce()
    expect(api.addPushDevice).toHaveBeenCalledWith({ endpoint: ENDPOINT, keys: { p256dh: 'p256dh', auth: 'auth' }, application_server_key: KEY })
    expect(rememberedChoices('alice')).toEqual({ hide_content: false, label: 'Chrome on Linux' })
    expect(within(await deviceList()).getByText('This device')).toBeInTheDocument()

    await userEvent.click(toggle)
    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'false')
    })
    expect(api.removePushDevice).toHaveBeenCalledWith(9)
    expect(manager.subscription).toBeNull()
    expect(pushWanted('alice')).toBe(false)
  })

  it('asks the permission from the switch, and says what to do when it is refused', async () => {
    const fake = stubNotification('default', 'denied')
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const toggle = await pushSwitch()
    await waitFor(() => {
      expect(toggle).toBeEnabled()
    })
    await userEvent.click(toggle)
    expect(fake.requestPermission).toHaveBeenCalledOnce()
    expect(await screen.findByText(/This browser blocks Mailroom's notifications/)).toBeInTheDocument()
    expect(screen.getByText(/^Chrome, Edge and similar:/)).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(toggle).toBeDisabled()
    expect(manager.subscribe).not.toHaveBeenCalled()
    expect(pushWanted('alice')).toBe(false)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it("says so when the server refuses this browser's push service", async () => {
    api.addPushDevice.mockRejectedValueOnce(
      new ApiRequestError(400, { detail: { code: 'push_service_unknown', message: 'Not on the list' } }, 'Not on the list'),
    )
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const toggle = await pushSwitch()
    await waitFor(() => {
      expect(toggle).toBeEnabled()
    })
    await userEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent("This browser's push service is not one this server sends to, so push cannot reach it.")
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(pushWanted('alice')).toBe(false)
  })

  it('says so where the browser cannot receive push', async () => {
    vi.stubGlobal('PushManager', undefined)
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    expect(await screen.findByText('This browser cannot receive push notifications.')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('tells an iPhone in Safari to add Mailroom to the Home Screen first', async () => {
    vi.stubGlobal('PushManager', undefined)
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1')
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    expect(await screen.findByText(/Add Mailroom to the Home Screen first/)).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    agent.mockRestore()
  })

  it('says when the server does not push', async () => {
    api.getPushStatus.mockResolvedValue({ available: false, reason: 'secrets_key_missing', public_key: null })
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    expect(await screen.findByText(/This server does not send push notifications/)).toBeInTheDocument()
  })

  it("hides this device's sender and subject, remembered for a sign-in again", async () => {
    pushOn()
    setPushWanted('alice', true)
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const hide = await screen.findByRole('switch', { name: 'Hide sender, subject and preview' })
    expect(hide).toHaveAttribute('aria-checked', 'false')
    expect(hide).toHaveAccessibleDescription(/Default: off$/)
    await userEvent.click(hide)
    await waitFor(() => {
      expect(hide).toHaveAttribute('aria-checked', 'true')
    })
    expect(api.changePushDevice).toHaveBeenCalledWith(1, { hide_content: true })
    expect(within(await deviceList()).getByText('Hides sender, subject and preview')).toBeInTheDocument()
    expect(rememberedChoices('alice')).toEqual({ hide_content: true, label: null })
  })

  it('tells an Android device with push on to let the browser use the battery freely', async () => {
    pushOn()
    setPushWanted('alice', true)
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36')
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    expect(await screen.findByText(/set this browser's battery use to Unrestricted/)).toBeInTheDocument()
    agent.mockRestore()
  })

  it('says nothing of the battery elsewhere', async () => {
    pushOn()
    setPushWanted('alice', true)
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    expect(await screen.findByRole('switch', { name: 'Hide sender, subject and preview' })).toBeInTheDocument()
    expect(screen.queryByText(/battery/)).not.toBeInTheDocument()
  })

  it.each([
    ['the device is gone already', new ApiRequestError(404, { detail: 'No such device' }, 'No such device')],
    ['the server cannot be reached', new TypeError('Failed to fetch')],
  ])('turns push off for good when %s', async (_, failure) => {
    pushOn()
    setPushWanted('alice', true)
    api.removePushDevice.mockRejectedValueOnce(failure)
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const toggle = await pushSwitch()
    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    })
    await userEvent.click(toggle)
    await waitFor(() => {
      expect(manager.subscription).toBeNull()
    })
    expect(pushWanted('alice')).toBe(false)
  })

  it('lists the devices with their service, sign-in and last outcomes in words', async () => {
    pushOn({ last_ok_at: '2026-11-26T09:30:00.000Z' })
    server.devices.push(
      device({ id: 2, current: false, label: 'Firefox on Android', service: 'mozilla', last_error: 'http_403', last_error_at: '2026-11-26T08:00:00.000Z' }),
      device({ id: 3, current: false, label: null, service: 'apple', signed_in: false, last_error: 'timeout', last_error_at: '2026-11-26T08:00:00.000Z' }),
      device({ id: 4, current: false, label: 'Old laptop', service: 'microsoft', last_error: 'service_unknown', last_error_at: '2026-11-26T08:00:00.000Z' }),
      device({ id: 5, current: false, label: 'Tablet', service: 'other', last_error: 'http_400', last_error_at: '2026-11-26T08:00:00.000Z' }),
    )
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const rows = within(await deviceList()).getAllByRole('listitem').filter((item) => item.parentElement?.getAttribute('aria-label') === 'Devices with push')
    expect(rows).toHaveLength(5)
    const [mine, firefox, unnamed, laptop, tablet] = rows as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    expect(mine).toHaveTextContent('Chrome on LinuxThis device')
    expect(mine).toHaveTextContent("Through Google's push service (Chrome, Android)")
    expect(mine).toHaveTextContent('Last delivered')
    expect(within(mine).queryByRole('button', { name: /^Send a test/ })).not.toBeInTheDocument()
    expect(firefox).toHaveTextContent("Through Mozilla's push service (Firefox)")
    expect(firefox).toHaveTextContent('Nothing delivered yet')
    expect(firefox).toHaveTextContent(/Last error .*: the push service refused this server's key \(HTTP 403\)/)
    expect(within(firefox).getByRole('button', { name: 'Send a test to Firefox on Android' })).toBeEnabled()
    expect(unnamed).toHaveTextContent('Unnamed device')
    expect(unnamed).toHaveTextContent('Signed out: gets nothing until you sign in there again')
    expect(unnamed).toHaveTextContent('the push service did not answer in time.')
    expect(within(unnamed).queryByRole('button', { name: /^Send a test/ })).not.toBeInTheDocument()
    expect(laptop).toHaveTextContent('the push service is not one this server sends to.')
    expect(tablet).toHaveTextContent('the push service refused it (HTTP 400).')
  })

  it('renames a device, and clears its name when left empty', async () => {
    pushOn()
    server.devices.push(device({ id: 2, current: false, label: 'Firefox on Android' }))
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    await userEvent.click(await screen.findByRole('button', { name: 'Rename Firefox on Android' }))
    const name = screen.getByLabelText('Name of Firefox on Android')
    expect(name).toHaveFocus()
    await userEvent.clear(name)
    await userEvent.type(name, 'Phone{Enter}')
    expect(api.changePushDevice).toHaveBeenCalledWith(2, { label: 'Phone' })
    await userEvent.click(await screen.findByRole('button', { name: 'Rename Phone' }))
    await userEvent.clear(screen.getByLabelText('Name of Phone'))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(api.changePushDevice).toHaveBeenLastCalledWith(2, { label: null })
    expect(await screen.findByText('Unnamed device')).toBeInTheDocument()
  })

  it('removes another device after a confirm, and this one as turning push off', async () => {
    pushOn()
    setPushWanted('alice', true)
    server.devices.push(device({ id: 2, current: false, label: 'Firefox on Android' }))
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Firefox on Android' }))
    expect(screen.getByText('Stop push notifications to Firefox on Android?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(screen.queryByText('Firefox on Android')).not.toBeInTheDocument()
    })
    expect(api.removePushDevice).toHaveBeenCalledWith(2)
    expect(manager.subscription).not.toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Remove Chrome on Linux' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('No device gets push notifications yet.')).toBeInTheDocument()
    expect(api.removePushDevice).toHaveBeenLastCalledWith(1)
    expect(manager.subscription).toBeNull()
    expect(pushWanted('alice')).toBe(false)
    expect(await pushSwitch()).toHaveAttribute('aria-checked', 'false')
  })

  it("says a test to this device was sent once the push service took it", async () => {
    pushOn()
    api.testPushDevice.mockImplementationOnce((id: number) => {
      server.devices = server.devices.map((each) => ({ ...each, last_ok_at: '2026-11-26T10:00:02.000Z' }))
      return Promise.resolve({ job_id: 1, device_id: id, queued_at: server.queuedAt })
    })
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    await userEvent.click(await screen.findByRole('button', { name: 'Send a test' }))
    expect(await screen.findByText('Sent: the push service took it, and the notification should show on Chrome on Linux now.')).toBeInTheDocument()
    expect(api.testPushDevice).toHaveBeenCalledWith(1)
  })

  it('says which step a test stopped at: the push service, the server (429), or none answering in time', async () => {
    pushOn()
    server.devices.push(device({ id: 2, current: false, label: 'Firefox on Android', service: 'mozilla' }))
    api.testPushDevice.mockImplementationOnce((id: number) => {
      server.devices = server.devices.map((each) => (each.id === id ? { ...each, last_error: 'http_413', last_error_at: '2026-11-26T10:00:02.000Z' } : each))
      return Promise.resolve({ job_id: 1, device_id: id, queued_at: server.queuedAt })
    })
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    const test = await screen.findByRole('button', { name: 'Send a test to Firefox on Android' })
    await userEvent.click(test)
    expect(await screen.findByText('The test stopped at the push service: the push service refused it (HTTP 413).')).toBeInTheDocument()

    api.testPushDevice.mockRejectedValueOnce(
      new ApiRequestError(429, { detail: { code: 'push_test_limited', message: 'Too many test notifications' } }, 'Too many test notifications'),
    )
    await userEvent.click(test)
    expect(await screen.findByText('The test stopped at the server: too many tests in a minute. Wait a minute and try again.')).toBeInTheDocument()

    // Queued after the error recorded above: no answer to this one.
    server.queuedAt = '2026-11-26T10:05:00.000Z'
    await userEvent.click(test)
    expect(await screen.findByText(/^Not confirmed yet: the push service has not answered within 30 seconds/)).toBeInTheDocument()
  })

  it('stops a test to this device at the permission when it was blocked since', async () => {
    pushOn()
    stubNotification('denied')
    renderSignedIn(<Settings />, ALICE)
    await openRow('Devices with push')
    await userEvent.click(await screen.findByRole('button', { name: 'Send a test' }))
    expect(await screen.findByText(/^The test stopped at the permission/)).toBeInTheDocument()
    expect(api.testPushDevice).not.toHaveBeenCalled()
    // Still on, so it can be turned off.
    expect(await pushSwitch()).toBeEnabled()
  })
})
