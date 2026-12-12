import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

import '@testing-library/jest-dom/vitest'
import i18n, { i18nReady } from '@/i18n/i18n.ts'

// jsdom lays nothing out, so a virtualised list would show no row.
vi.mock('@tanstack/react-virtual', () => import('./fake-virtualizer.ts'))

// findBy* and waitFor wait on the app's own work: rendering, the fake server's answers, a lazy
// screen's code, a debounce. Under load that takes several times as long, so this limit is no
// measure of anything; it only turns a wait that never ends into a failure that shows the page, well
// within testTimeout. Tests take it as it is, and wait with these rather than vi.waitFor, whose
// limit is 1 s, unless fake timers need its stepping.
configure({ asyncUtilTimeout: 10_000 })

await i18nReady
// Tests assert on the English copy whatever the machine's locale.
await i18n.changeLanguage('en')

// jsdom has `<dialog>` but not its methods. As a browser does, opening it focuses the first thing in
// it that takes focus.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true
    this.querySelector<HTMLElement>('input, select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])')?.focus()
  },
  close(this: HTMLDialogElement) {
    this.open = false
  },
})

// The rich-text editor (ProseMirror) measures the selection to keep it in view; jsdom lays nothing
// out, and has no such measures of a range or a point.
Object.assign(Range.prototype, {
  getClientRects: () => Object.assign([], { item: () => null }),
  getBoundingClientRect: () => new DOMRect(),
})
Object.assign(Document.prototype, { elementFromPoint: () => null })

// axe draws text on a canvas to tell icon fonts apart; jsdom has none, and says so on every run.
Object.assign(HTMLCanvasElement.prototype, { getContext: () => null })

afterEach(() => {
  cleanup()
  // What a screen keeps in the browser (the folder tree's open levels) does not leak into the next test.
  window.localStorage.clear()
})
