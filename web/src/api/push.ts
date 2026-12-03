import { z } from 'zod'
import { apiDelete, apiGetJson, apiPatchJson, apiPostJson } from './http.ts'

const pushStatusSchema = z.object({
  available: z.boolean(),
  /** Why the instance does not push; `null` while it does. */
  reason: z.enum(['secrets_key_missing']).nullable(),
  /** The VAPID public key, base64url: `PushManager.subscribe`'s `applicationServerKey`. */
  public_key: z.string().nullable(),
})
export type PushStatus = z.infer<typeof pushStatusSchema>

export const pushDeviceSchema = z.object({
  id: z.number(),
  label: z.string().nullable(),
  /** This browser's. */
  current: z.boolean(),
  /** Its session is live: nothing is pushed to one that signed out or expired. */
  signed_in: z.boolean(),
  /** Whose push service delivers to it. */
  service: z.enum(['google', 'mozilla', 'apple', 'microsoft', 'other']),
  /** Its notifications say only that mail came. */
  hide_content: z.boolean(),
  created_at: z.string(),
  last_ok_at: z.string().nullable(),
  /** A short code for the push service's last refusal. */
  last_error: z.string().nullable(),
  last_error_at: z.string().nullable(),
})
export type PushDevice = z.infer<typeof pushDeviceSchema>

/** What `PushSubscription.toJSON()` gives, the key it was made with, and the device's choices. */
export interface NewPushDevice {
  endpoint: string
  keys: { p256dh: string; auth: string }
  /** The instance's key it was made with (base64url): 409 `push_key_changed` once replaced. */
  application_server_key?: string
  /** The endpoint its push service renewed: that device gives way, keeping its name and choices. */
  replaces?: string
  /** Omitted: the name it had, or the browser and system it signed in from. */
  label?: string
  /** Omitted: as it had it, or off. */
  hide_content?: boolean
}

export interface PushDeviceChange {
  /** `null`: no name. */
  label?: string | null
  hide_content?: boolean
}

const PATH = '/api/v1/me/push'

/** Whether the instance pushes, and the key to subscribe with. */
export function getPushStatus(signal?: AbortSignal): Promise<PushStatus> {
  return apiGetJson(PATH, { init: { signal }, schema: pushStatusSchema })
}

/** The user's devices, this browser's first. */
export function listPushDevices(signal?: AbortSignal): Promise<PushDevice[]> {
  return apiGetJson(`${PATH}/devices`, { init: { signal }, schema: z.array(pushDeviceSchema) })
}

/** Keep this browser's subscription as a device of the user's. */
export function addPushDevice(device: NewPushDevice): Promise<PushDevice> {
  return apiPostJson(`${PATH}/devices`, device, { schema: pushDeviceSchema })
}

export function changePushDevice(id: number, change: PushDeviceChange): Promise<PushDevice> {
  return apiPatchJson(`${PATH}/devices/${String(id)}`, change, { schema: pushDeviceSchema })
}

/** Forget it: nothing is pushed to it any more. */
export function removePushDevice(id: number): Promise<null> {
  return apiDelete(`${PATH}/devices/${String(id)}`)
}

const testPushSchema = z.object({
  job_id: z.number(),
  device_id: z.number(),
  /** The outcome is the device's `last_ok_at` or `last_error_at` once later than this. */
  queued_at: z.string(),
})
export type TestPush = z.infer<typeof testPushSchema>

/** Queue a test notification to the device, or to this browser's. */
export function testPushDevice(id: number | 'current'): Promise<TestPush> {
  return apiPostJson(`${PATH}/devices/${String(id)}/test`, undefined, { schema: testPushSchema })
}
