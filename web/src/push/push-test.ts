/**
 * A test notification to one of the user's devices, step by step, for the Notifications settings:
 * for this browser its permission, service worker and subscription first, then the server queues
 * it (`POST /me/push/devices/{id}/test`), and the device's record tells whether the push service
 * took it (`last_ok_at` or `last_error_at` later than `queued_at`).
 */
import { listPushDevices, testPushDevice, type PushDevice } from '@/api/push.ts'

import { currentSubscription, pushSupported } from './push.ts'
import { serviceWorkerRegistration } from './service-worker.ts'

/**
 * Where a test stopped: this browser's `permission`, `service_worker` or `subscription`; the
 * `server` refusing (`error`, the API's); the `push_service` refusing (`code`, the device's
 * `last_error`, or `gone` when the push service no longer knows it and the server forgot it);
 * `sent` (the push service took it); or `unconfirmed` (no answer recorded within the wait).
 */
export type PushTestResult =
  | { step: 'permission' | 'service_worker' | 'subscription' }
  | { step: 'server'; error: unknown }
  | { step: 'push_service'; code: string }
  | { step: 'sent' }
  | { step: 'unconfirmed' }

export interface PushTestTiming {
  /** Between two reads of the devices. */
  everyMs: number
  /** How long the outcome is waited for. */
  forMs: number
  /** Waits `ms` (a test's fake clock). */
  wait?: (ms: number) => Promise<void>
}

export const PUSH_TEST_TIMING: PushTestTiming = { everyMs: 2_000, forMs: 30_000 }

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/** Whether `at` is later than `since` (ISO dates). */
function later(at: string | null, since: string): boolean {
  return at !== null && Date.parse(at) > Date.parse(since)
}

/** This browser's own checks before a test to its device: what would keep a push from showing. */
async function browserReady(): Promise<PushTestResult | null> {
  if (!pushSupported() || Notification.permission !== 'granted') {
    return { step: 'permission' }
  }
  if ((await serviceWorkerRegistration()) === null) {
    return { step: 'service_worker' }
  }
  if ((await currentSubscription()) === null) {
    return { step: 'subscription' }
  }
  return null
}

/**
 * Sends a test to `device` (this browser's when it is `current`, checked here first) and waits for
 * the push service's answer; `onQueued` is told when the server queued it.
 */
export async function runPushTest(
  device: Pick<PushDevice, 'id' | 'current'>,
  onQueued: () => void = () => undefined,
  timing: PushTestTiming = PUSH_TEST_TIMING,
  signal?: AbortSignal,
): Promise<PushTestResult> {
  if (device.current) {
    const stopped = await browserReady()
    if (stopped !== null) {
      return stopped
    }
  }
  let queuedAt: string
  try {
    queuedAt = (await testPushDevice(device.id)).queued_at
  } catch (error) {
    return { step: 'server', error }
  }
  onQueued()
  const wait = timing.wait ?? sleep
  for (let waited = 0; waited < timing.forMs; waited += timing.everyMs) {
    await wait(timing.everyMs)
    if (signal?.aborted === true) {
      break
    }
    let devices: PushDevice[]
    try {
      devices = await listPushDevices(signal)
    } catch {
      continue
    }
    const now = devices.find((each) => each.id === device.id)
    if (now === undefined) {
      return { step: 'push_service', code: 'gone' }
    }
    if (later(now.last_ok_at, queuedAt)) {
      return { step: 'sent' }
    }
    if (later(now.last_error_at, queuedAt) && now.last_error !== null) {
      return { step: 'push_service', code: now.last_error }
    }
  }
  return { step: 'unconfirmed' }
}
