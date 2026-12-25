import { formatDateTime, formatDay, formatTime } from '@/lib/format.ts'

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

/** An offset as people write it: `UTC+7`, `UTC-3:30`. */
export function offsetLabel(minutes: number): string {
  const size = Math.abs(minutes)
  const rest = size % 60
  return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(size / 60))}${rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`}`
}

/**
 * When a message was written on its sender's clock, from the offset its date carries; with the day
 * only where it is another than the reader's. Null where that says nothing: a date in UTC, which many servers
 * write whatever the sender's zone, or the same time as the reader's.
 */
export function senderTime(language: string, iso: string, timeZone: string): TheirTime | null {
  const ahead = offsetMinutes(iso)
  const at = Date.parse(iso)
  if (ahead === null || ahead === 0 || Number.isNaN(at)) {
    return null
  }
  // Their wall clock, read as UTC: not every browser takes an offset as a time zone.
  const theirs = new Date(at + ahead * 60_000).toISOString()
  if (formatDateTime(language, theirs, 'UTC') === formatDateTime(language, iso, timeZone)) {
    return null
  }
  const sameDay = formatDay(language, theirs, 'UTC') === formatDay(language, iso, timeZone)
  return { when: (sameDay ? formatTime : formatDateTime)(language, theirs, 'UTC'), zone: offsetLabel(ahead) }
}
