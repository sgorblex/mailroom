import { describe, expect, it } from 'vitest'

import { eventTime, offsetLabel, offsetMinutes, senderTime } from './their-time.ts'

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
    expect([0, 420, -180, 330, -210].map(offsetLabel)).toEqual(['UTC', 'UTC+7', 'UTC-3', 'UTC+5:30', 'UTC-3:30'])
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

describe('eventTime', () => {
  const event = { all_day: false, start: '2026-12-14T09:00:00+00:00', end: '2026-12-14T10:30:00+00:00' }

  it("gives an event's times in its own zone, named or an offset", () => {
    expect(eventTime('en-GB', { ...event, time_zone: 'America/New_York' }, 'Europe/Rome')).toEqual({
      when: expect.stringMatching(/^04:00\D+05:30$/) as string,
      zone: 'America/New York',
    })
    expect(eventTime('en-GB', { ...event, end: null, time_zone: '+05:30' }, 'Europe/Rome')).toEqual({ when: '14:30', zone: 'UTC+5:30' })
  })

  it('gives its day too where it is another', () => {
    expect(eventTime('en-GB', { ...event, time_zone: '-10:00' }, 'Europe/Rome')).toEqual({
      when: expect.stringMatching(/^Sunday,? 13 December 2026\D+23:00\D+Monday,? 14 December 2026\D+00:30$/) as string,
      zone: 'UTC-10',
    })
  })

  it("says nothing for the reader's own zone given as an offset, the clocks changing before the end", () => {
    const weekend = { all_day: false, start: '2026-10-24T07:00:00+00:00', end: '2026-10-26T16:00:00+00:00', time_zone: '+02:00' }
    expect(eventTime('en-GB', weekend, 'Europe/Rome')).toBeNull()
  })

  it('says nothing for the same time, whole days, or a zone it does not know', () => {
    expect(eventTime('en-GB', { ...event, time_zone: 'Europe/Paris' }, 'Europe/Rome')).toBeNull()
    expect(eventTime('en-GB', { ...event, time_zone: null }, 'Europe/Rome')).toBeNull()
    expect(eventTime('en-GB', { ...event, time_zone: 'Mars/Base' }, 'Europe/Rome')).toBeNull()
    expect(eventTime('en-GB', { all_day: true, start: '2026-12-24', end: '2026-12-24', time_zone: 'Asia/Tokyo' }, 'Europe/Rome')).toBeNull()
  })
})
