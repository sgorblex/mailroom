import { cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

import '@testing-library/jest-dom/vitest'
import i18n, { i18nReady } from '@/i18n/i18n.ts'
import { resetConnection } from '@/lib/connection.ts'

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

// The files of a worker share its modules and its page (vitest.config.ts), so what a test leaves in
// them does not leak into the next: a request that failed, even one that ended after its test, leaves
// the app offline.
beforeEach(() => {
  resetConnection()
})

afterEach(() => {
  cleanup()
  // What a screen keeps in the browser (the folder tree's open levels), and the look it gave the page.
  window.localStorage.clear()
  const root = document.documentElement
  root.classList.remove('dark')
  delete root.dataset['accent']
  delete root.dataset['textSize']
})
