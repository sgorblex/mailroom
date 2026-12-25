import { readDevicePref, writeDevicePref } from '@/lib/device-prefs.ts'

/** How often this browser's user said *Not now* to installing the app, and when last (ms). */
interface Dismissals {
  count: number
  at: number
}

const PREF = 'installDismissals'
const NONE: Dismissals = { count: 0, at: 0 }

const HIDDEN_FOR_MS = 30 * 24 * 60 * 60_000
/** The dismissal that hides the card for good. */
const LAST = 3

function isDismissals(value: unknown): value is Dismissals {
  const { count, at } = (typeof value === 'object' && value !== null ? value : {}) as Partial<Dismissals>
  return typeof count === 'number' && typeof at === 'number'
}

/** Whether installing may be suggested here: 30 days after a *Not now*, never after the third. */
export function installDue(): boolean {
  const { count, at } = readDevicePref(PREF, NONE, isDismissals)
  return count === 0 || (count < LAST && Date.now() - at >= HIDDEN_FOR_MS)
}

export function dismissInstall(): void {
  const { count } = readDevicePref(PREF, NONE, isDismissals)
  writeDevicePref(PREF, { count: count + 1, at: Date.now() } satisfies Dismissals)
}
