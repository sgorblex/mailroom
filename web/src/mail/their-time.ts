import type { Invite } from '@/api/mail.ts'
import { formatDateTime, formatDay, formatTime } from '@/lib/format.ts'
import { timeZoneLabel } from '@/lib/time-zone.ts'

import { inviteTime } from './invite-time.ts'

/** A time on another person's clock, and that clock's name. */
export interface TheirTime {
  when: string
  zone: string
}

/** How far ahead of UTC an ISO 8601 time's offset (or an offset alone) is, in minutes; null without one. */
export function offsetMinutes(text: string): number | null {
  const found = /([+-])(\d{2}):(\d{2})$/.exec(text)
  if (found === null) {
    return null
  }
  const minutes = Number(found[2]) * 60 + Number(found[3])
  return found[1] === '-' ? -minutes : minutes
}

/** An offset as people write it: `UTC`, `UTC+7`, `UTC-3:30`. */
export function offsetLabel(minutes: number): string {
  if (minutes === 0) {
    return 'UTC'
  }
  const size = Math.abs(minutes)
  const rest = size % 60
  return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(size / 60))}${rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`}`
}

/**
 * The wall clock `minutes` ahead of UTC at the instant `iso`, as a time in UTC that reads the same:
 * not every browser takes an offset as a time zone.
 */
function shifted(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString()
}

/**
 * When a message was written on its sender's clock, from the offset its date carries; with the
 * day only where it is another than the reader's. Null where that says nothing: a date in UTC, which
 * many servers write whatever the sender's zone, or the same time as the reader's.
 */
export function senderTime(language: string, iso: string, timeZone: string): TheirTime | null {
  const ahead = offsetMinutes(iso)
  if (ahead === null || ahead === 0 || Number.isNaN(Date.parse(iso))) {
    return null
  }
  const theirs = shifted(iso, ahead)
  if (formatDateTime(language, theirs, 'UTC') === formatDateTime(language, iso, timeZone)) {
    return null
  }
  const sameDay = formatDay(language, theirs, 'UTC') === formatDay(language, iso, timeZone)
  return { when: (sameDay ? formatTime : formatDateTime)(language, theirs, 'UTC'), zone: offsetLabel(ahead) }
}

/**
 * When an invitation's event is in the zone it was written in, its times alone where it is all on one
 * day, the reader's too. Null for whole days, an event that names no zone or one this browser does not know, and
 * the same time as the reader's.
 */
export function eventTime(language: string, invite: Pick<Invite, 'all_day' | 'start' | 'end' | 'time_zone'>, timeZone: string): TheirTime | null {
  const { all_day, start, end, time_zone: zone } = invite
  if (all_day || zone === null || start === null || Number.isNaN(Date.parse(start))) {
    return null
  }
  const last = end === null || Number.isNaN(Date.parse(end)) ? start : end
  const ahead = offsetMinutes(zone)
  const theirs = ahead === null ? { all_day, start, end: last } : { all_day, start: shifted(start, ahead), end: shifted(last, ahead) }
  const theirZone = ahead === null ? zone : 'UTC'
  try {
    // The start alone: an offset is the start's, and the end may be past a clock change.
    if (formatDateTime(language, theirs.start, theirZone) === formatDateTime(language, start, timeZone)) {
      return null
    }
    const day = formatDay(language, start, timeZone)
    const oneDay = [
      formatDay(language, last, timeZone),
      formatDay(language, theirs.start, theirZone),
      formatDay(language, theirs.end, theirZone),
    ].every((each) => each === day)
    const when = inviteTime(language, theirs, theirZone, { day: !oneDay })
    return when === null ? null : { when, zone: ahead === null ? timeZoneLabel(zone) : offsetLabel(ahead) }
  } catch (error) {
    if (error instanceof RangeError) {
      return null
    }
    throw error
  }
}
