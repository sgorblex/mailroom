import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiRequestError } from '@/api/http.ts'
import type { PushDevice } from '@/api/push.ts'
import { stubNotification } from '@/test/fake-notification.ts'

import { runPushTest, type PushTestTiming } from './push-test.ts'

const api = vi.hoisted(() => ({ listPushDevices: vi.fn(), testPushDevice: vi.fn() }))
vi.mock('@/api/push.ts', () => api)

const browser = vi.hoisted(() => ({ supported: true, registration: true, subscription: true }))
vi.mock('./push.ts', () => ({
  pushSupported: () => browser.supported,
  currentSubscription: () => Promise.resolve(browser.subscription ? {} : null),
}))
vi.mock('./service-worker.ts', () => ({
  serviceWorkerRegistration: () => Promise.resolve(browser.registration ? {} : null),
}))

const QUEUED = '2026-11-26T10:00:00.000Z'
const LATER = '2026-11-26T10:00:03.000Z'
const EARLIER = '2026-11-26T09:00:00.000Z'

function device(fields: Partial<PushDevice> = {}): PushDevice {
  return {
    id: 4,
    label: 'Phone',
    current: true,
    signed_in: true,
    service: 'google',
    hide_content: false,
    created_at: EARLIER,
    last_ok_at: null,
    last_error: null,
    last_error_at: null,
    ...fields,
  }
}

/** Five reads at most, without waiting. */
const timing: PushTestTiming = { everyMs: 2_000, forMs: 10_000, wait: () => Promise.resolve() }

beforeEach(() => {
  stubNotification('granted')
  Object.assign(browser, { supported: true, registration: true, subscription: true })
  api.testPushDevice.mockResolvedValue({ job_id: 1, device_id: 4, queued_at: QUEUED })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('runPushTest', () => {
  it("is sent once the device's last success is later than the queueing", async () => {
    api.listPushDevices
      .mockResolvedValueOnce([device({ last_ok_at: EARLIER })])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([device({ last_ok_at: LATER })])
    const queued = vi.fn()
    await expect(runPushTest(device(), queued, timing)).resolves.toEqual({ step: 'sent' })
    expect(api.testPushDevice).toHaveBeenCalledWith(4)
    expect(queued).toHaveBeenCalledOnce()
    expect(api.listPushDevices).toHaveBeenCalledTimes(3)
  })

  it("stops at the push service with the device's error, or when the server forgot the device", async () => {
    api.listPushDevices.mockResolvedValueOnce([device({ last_error: 'http_403', last_error_at: LATER })])
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'push_service', code: 'http_403' })
    api.listPushDevices.mockResolvedValueOnce([device({ id: 5 })])
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'push_service', code: 'gone' })
  })

  it('is unconfirmed when nothing is recorded within the wait', async () => {
    api.listPushDevices.mockResolvedValue([device({ last_error: 'timeout', last_error_at: EARLIER })])
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'unconfirmed' })
    expect(api.listPushDevices).toHaveBeenCalledTimes(5)
  })

  it("stops at the server's refusal, a 429 among them", async () => {
    const limited = new ApiRequestError(429, { detail: { code: 'push_test_limited', message: 'Too many' } }, 'Too many')
    api.testPushDevice.mockRejectedValue(limited)
    const queued = vi.fn()
    await expect(runPushTest(device(), queued, timing)).resolves.toEqual({ step: 'server', error: limited })
    expect(queued).not.toHaveBeenCalled()
    expect(api.listPushDevices).not.toHaveBeenCalled()
  })

  it("checks this browser's permission, service worker and subscription first, in that order", async () => {
    browser.subscription = false
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'subscription' })
    browser.registration = false
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'service_worker' })
    stubNotification('denied')
    await expect(runPushTest(device(), undefined, timing)).resolves.toEqual({ step: 'permission' })
    expect(api.testPushDevice).not.toHaveBeenCalled()
  })

  it("does not check this browser for another device's test", async () => {
    stubNotification('denied')
    api.listPushDevices.mockResolvedValueOnce([device({ id: 7, current: false, last_ok_at: LATER })])
    await expect(runPushTest(device({ id: 7, current: false }), undefined, timing)).resolves.toEqual({ step: 'sent' })
    expect(api.testPushDevice).toHaveBeenCalledWith(7)
  })
})
