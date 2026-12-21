import { describe, expect, it } from 'vitest'

import type { OfflineConfig } from './config.ts'
import { SYNC_EVERY_MS, syncDue, syncKey } from './sync-runner.ts'

const NOW = Date.parse('2026-12-21T10:00:00Z')
const CHOICES = { grouped: true, included: false, dark: false }
const BASE: OfflineConfig = { user: 'ada', folders: { 3: ['Work', 'Bills'] }, since: 0, seenAt: NOW, syncedAt: null }

describe('a sync of the kept mail', () => {
  it('is due before the first, and once the last is old', () => {
    expect(syncDue(BASE, CHOICES, NOW)).toBe(true)
    const synced = { ...BASE, syncedAt: NOW - 60_000, syncedWith: syncKey(BASE, CHOICES) }
    expect(syncDue(synced, CHOICES, NOW)).toBe(false)
    expect(syncDue(synced, CHOICES, NOW - 60_000 + SYNC_EVERY_MS)).toBe(true)
  })

  it('is due at once when the folders or the list choices changed since the last', () => {
    const synced = { ...BASE, syncedAt: NOW - 60_000, syncedWith: syncKey(BASE, CHOICES) }
    expect(syncDue({ ...synced, folders: { 3: ['Bills', 'Work'] } }, CHOICES, NOW)).toBe(false)
    expect(syncDue({ ...synced, folders: { 3: ['Work'] } }, CHOICES, NOW)).toBe(true)
    expect(syncDue(synced, { ...CHOICES, dark: true }, NOW)).toBe(true)
    // A sync before the device noted what it kept.
    expect(syncDue({ ...BASE, syncedAt: NOW - 60_000 }, CHOICES, NOW)).toBe(true)
  })
})
