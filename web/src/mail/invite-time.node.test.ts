import { describe, expect, it } from 'vitest'

import { inviteTime } from './invite-time.ts'

describe('inviteTime', () => {
  it("names the day once for an event within one, in the reader's zone", () => {
    const invite = { all_day: false, start: '2026-12-14T09:00:00+00:00', end: '2026-12-14T10:30:00+00:00' }
    expect(inviteTime('en-GB', invite, 'Europe/Rome')).toMatch(/^Monday,? 14 December 2026\D+10:00\D+11:30$/)
  })

  it('keeps whole days on their own day, whatever the zone', () => {
    expect(inviteTime('en-GB', { all_day: true, start: '2026-12-24', end: '2026-12-24' }, 'America/New_York')).toMatch(
      /^Thursday,? 24 December 2026$/,
    )
  })

  it('shows the start alone without an end, and nothing without a start', () => {
    expect(inviteTime('en-GB', { all_day: false, start: '2026-12-14T09:00:00Z', end: null }, 'UTC')).toMatch(/^Monday,? 14 December 2026\D+09:00$/)
    expect(inviteTime('en-GB', { all_day: false, start: null, end: null }, 'UTC')).toBeNull()
  })
})
