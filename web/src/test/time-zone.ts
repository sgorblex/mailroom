import { vi } from 'vitest'

// Read once: a second call would otherwise wrap the first one's mock, which is itself.
// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
const real = Intl.DateTimeFormat.prototype.resolvedOptions

/** Puts the browser in `timeZone` until the mocks are restored: call it before rendering. */
export function inTimeZone(timeZone: string): void {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), timeZone }
  })
}
