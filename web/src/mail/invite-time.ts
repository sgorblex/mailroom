import type { Invite } from '@/api/mail.ts'

type EventTimes = Pick<Invite, 'all_day' | 'start' | 'end'>

/**
 * When an invitation's event is, in the reader's language and `timeZone`, or its times alone without
 * `day`; null when that could not be told.
 */
export function inviteTime(language: string, invite: EventTimes, timeZone: string | undefined, { day = true }: { day?: boolean } = {}): string | null {
  if (invite.start === null) {
    return null
  }
  const start = new Date(invite.start)
  const end = new Date(invite.end ?? invite.start)
  if (Number.isNaN(start.getTime())) {
    return null
  }
  const format = new Intl.DateTimeFormat(
    language,
    // A day alone is read as midnight UTC: shown in UTC, it stays that day.
    invite.all_day ? { dateStyle: 'full', timeZone: 'UTC' } : { dateStyle: day ? 'full' : undefined, timeStyle: 'short', timeZone },
  )
  return end.getTime() > start.getTime() ? format.formatRange(start, end) : format.format(start)
}
