import type { MailAddress } from '@/api/mail.ts'

/** A sender or recipient as a person reads it: the name when there is one. */
export function addressLabel(address: MailAddress): string {
  return address.name === '' ? address.address : address.name
}

/** `Name <address>`, or the bare address. */
export function addressFull(address: MailAddress): string {
  return address.name === '' ? address.address : `${address.name} <${address.address}>`
}

/** A size in bytes, in the reader's language and the unit that keeps it short. */
export function formatSize(language: string, bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: units[unit],
    unitDisplay: 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value)
}

const dayFormats = new Map<string | undefined, Intl.DateTimeFormat>()

/** The calendar day `date` falls on in `timeZone`. */
export function dayIn(date: Date, timeZone: string | undefined): string {
  let format = dayFormats.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dayFormats.set(timeZone, format)
  }
  return format.format(date)
}

/**
 * A list row's date in `timeZone` (the browser's when `undefined`): the time for `today` (its
 * `useToday`), else the date; text that is no date shows as it is.
 */
export function formatListDate(
  language: string,
  iso: string | null,
  timeZone: string | undefined,
  today: string,
): string {
  if (iso === null) {
    return ''
  }
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return new Intl.DateTimeFormat(
    language,
    dayIn(date, timeZone) === today ? { timeStyle: 'short', timeZone } : { dateStyle: 'medium', timeZone },
  ).format(date)
}

/**
 * When a held send goes, short enough for a list row: its time today, else its day and time
 * (`16 Dec, 09:00`).
 */
export function formatSendTime(language: string, iso: string, timeZone: string | undefined, today: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return new Intl.DateTimeFormat(
    language,
    dayIn(date, timeZone) === today
      ? { timeStyle: 'short', timeZone }
      : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone },
  ).format(date)
}
