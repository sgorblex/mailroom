import { describe, expect, it } from 'vitest'

import { offsetLabel, offsetMinutes, senderTime } from './their-time.ts'

describe('offsetMinutes', () => {
  it('reads the offset a time ends with', () => {
    expect(offsetMinutes('2026-12-25T15:42:00+07:00')).toBe(420)
    expect(offsetMinutes('2026-12-25T15:42:00-03:30')).toBe(-210)
    expect(offsetMinutes('2026-12-25T15:42:00Z')).toBeNull()
    expect(offsetMinutes('2026-12-25')).toBeNull()
  })
})

describe('offsetLabel', () => {
  it('leaves out minutes there are none of', () => {
    expect([420, -180, 330, -210].map(offsetLabel)).toEqual(['UTC+7', 'UTC-3', 'UTC+5:30', 'UTC-3:30'])
  })
})

describe('senderTime', () => {
  it("gives the time on the sender's clock, and the day where it is another", () => {
    expect(senderTime('en-GB', '2026-12-25T15:42:00+07:00', 'Europe/Rome')).toEqual({ when: '15:42', zone: 'UTC+7' })
    expect(senderTime('en-GB', '2026-12-26T01:42:00+07:00', 'Europe/Rome')).toEqual({ when: '26 Dec 2026, 01:42', zone: 'UTC+7' })
  })

  it("says nothing for a date in UTC, or a time that is the reader's too", () => {
    expect(senderTime('en-GB', '2026-12-25T08:42:00Z', 'Europe/Rome')).toBeNull()
    expect(senderTime('en-GB', '2026-12-25T08:42:00+00:00', 'Europe/Rome')).toBeNull()
    expect(senderTime('en-GB', '2026-12-25T09:42:00+01:00', 'Europe/Rome')).toBeNull()
  })
})
