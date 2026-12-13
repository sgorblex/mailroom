import { z } from 'zod'
import { apiGetJson } from './http.ts'

const waitingSchema = z.object({ count: z.number(), late: z.number() })

/** How the instance is doing (`backend/mailroom/instance_health.py`); admins only. */
export const instanceHealthSchema = z.object({
  checked_at: z.string(),
  /** What needs attention, by code; none: all is well. */
  problems: z.array(z.string()),
  worker: z.object({ needed: z.boolean(), running: z.boolean(), last_finished_at: z.string().nullable() }),
  queue: z.object({
    waiting: z.number(),
    waiting_since: z.string().nullable(),
    running: z.number(),
    failed: z.array(z.object({ task: z.string(), count: z.number() })),
  }),
  sends: waitingSchema,
  snoozes: waitingSchema,
  /** The failing ones alone; `name` null for an account without one. */
  accounts: z.array(
    z.object({ username: z.string(), name: z.string().nullable(), reason: z.string(), last_synced_at: z.string().nullable() }),
  ),
  database: z.object({ size_bytes: z.number(), connections: z.number(), max_connections: z.number() }),
})
export type InstanceHealth = z.infer<typeof instanceHealthSchema>

export function getInstanceHealth(signal?: AbortSignal): Promise<InstanceHealth> {
  return apiGetJson('/api/v1/admin/health', { init: { signal }, schema: instanceHealthSchema })
}
