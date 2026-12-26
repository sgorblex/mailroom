import { useEffect } from 'react'

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"]):not([role="separator"])'

/** After what takes focus itself when its part of the page goes (an effect, the next frame). */
const SETTLE_MS = 60

/** A virtualised row scrolled out of sight goes within this of the scroll: nobody removed it. */
const SCROLL_MS = 250

/** Where what went stood: between two siblings, what replaces it coming between them. */
interface Place {
  parent: Node
  before: Node | null
  after: Node | null
}

const lost = (): boolean => document.activeElement === null || document.activeElement === document.body

/** The last input was a pointer, not a key or a screen reader. */
let pointer = false

/** Focus fell to the page under the keyboard: what closes a part of the page gives it a better place. */
export function focusLost(): boolean {
  return !pointer && lost()
}

function reachable(element: HTMLElement): boolean {
  // jsdom and older browsers have no `checkVisibility`.
  const shown = typeof element.checkVisibility === 'function' ? element.checkVisibility({ visibilityProperty: true }) : true
  return shown && element.closest('[inert], [hidden]') === null
}

const kind = (element: Element): string =>
  [element.tagName, element.getAttribute('type'), element.getAttribute('role'), element.getAttribute('name')].join(' ')
const label = (element: Element): string => element.getAttribute('aria-label') ?? element.textContent

/** The control of `choices` doing what `gone` did: its replacement, or the same one of the next row; else the first. */
function likest(choices: HTMLElement[], gone: HTMLElement): HTMLElement | undefined {
  const same = choices.filter((each) => kind(each) === kind(gone))
  return same.find((each) => label(each) === label(gone)) ?? same[0] ?? choices[0]
}

/** What takes the focus of `gone`: in what stands at its place now or follows, else what comes before, in the closest part of the page that has either. */
function nearest(gone: HTMLElement, place: Place): HTMLElement | null {
  let { parent, before, after }: Place = place
  // A modal dialog is all there is to reach, the page's content ends at its `main`, and what is
  // drawn straight in the body (a menu) gives focus back itself.
  while (!(parent instanceof HTMLBodyElement)) {
    // What is in its place now, else what followed it.
    let next = before?.parentNode === parent ? before.nextSibling : before === null ? parent.firstChild : after
    const controls =
      parent instanceof Element ? [...parent.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable) : []
    const start = next
    for (; next !== null; next = next.nextSibling) {
      const sibling = next
      const found = likest(controls.filter((each) => sibling.contains(each)), gone)
      if (found !== undefined) {
        return found
      }
    }
    const last = controls.findLast(
      (each) => start === null || (start.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_PRECEDING) !== 0,
    )
    if (last !== undefined) {
      return last
    }
    if ((parent instanceof Element && parent.matches('dialog, main')) || parent.parentNode === null) {
      return null
    }
    before = parent
    after = parent.nextSibling
    parent = parent.parentNode
  }
  return null
}

/**
 * Keeps keyboard focus in its place when what has it goes away (a recipient removed, a row moved to
 * Trash, a form's button once it is sent): what replaces it, or the control next to it, takes it,
 * rather than the page, from whose top the keyboard would start over (WCAG 2.4.3). What gives focus
 * a better place itself goes first. A button disabled while it works has focus back once it is
 * enabled. A new page starts from its top, and a row scrolled away takes nothing along. Only for who
 * is using the keyboard or a screen reader, whose clicks have no pointer: a tap never brings up a
 * phone's keyboard this way. Nothing scrolls to it.
 */
export function useKeptFocus(): void {
  useEffect(() => {
    let last: HTMLElement | null = null
    /** Where `last` stood, once it is gone. */
    let place: Place | null = null
    let scrolled = -Infinity
    let timer: ReturnType<typeof setTimeout> | undefined

    function settle(take: () => HTMLElement | null): void {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (lost()) {
          take()?.focus({ preventScroll: true })
        }
      }, SETTLE_MS)
    }

    const onFocus = (event: FocusEvent): void => {
      if (event.target instanceof HTMLElement) {
        last = event.target
        place = null
        clearTimeout(timer)
      }
    }
    const onPointer = (): void => {
      pointer = true
    }
    const onKey = (): void => {
      pointer = false
      // Left for the page itself, by a click beside it: nothing to keep.
      if (lost() && last?.isConnected === true && !last.matches(':disabled')) {
        last = null
      }
    }
    const onClick = (event: MouseEvent): void => {
      // A key's or a screen reader's click counts no presses.
      if (event.detail === 0) {
        pointer = false
      }
    }
    const onScroll = (): void => {
      scrolled = performance.now()
    }
    const observer = new MutationObserver((records) => {
      const gone = last
      if (gone === null || !focusLost()) {
        return
      }
      if (gone.isConnected) {
        const back = records.some((record) =>
          record.type === 'attributes' ? record.target.contains(gone) : [...record.addedNodes].some((node) => node.contains(gone)),
        )
        if (back && !gone.matches(':disabled')) {
          settle(() => gone)
        }
        return
      }
      for (const record of records) {
        // What it stood in may go after it.
        const held: Node = place?.parent ?? gone
        const removed = [...record.removedNodes].find((node) => node.contains(held))
        if (removed === undefined) {
          continue
        }
        const page = removed instanceof Element && (removed.matches('main') || removed.querySelector('main') !== null)
        if (page || performance.now() - scrolled < SCROLL_MS) {
          last = null
          clearTimeout(timer)
          return
        }
        const at: Place = { parent: record.target, before: record.previousSibling, after: record.nextSibling }
        place = at
        settle(() => nearest(gone, at))
      }
    })

    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['disabled'] })
    const capture = { capture: true, passive: true }
    document.addEventListener('focusin', onFocus)
    document.addEventListener('pointerdown', onPointer, capture)
    document.addEventListener('wheel', onPointer, capture)
    document.addEventListener('keydown', onKey, capture)
    document.addEventListener('click', onClick, capture)
    document.addEventListener('scroll', onScroll, capture)
    return () => {
      pointer = false
      clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('pointerdown', onPointer, capture)
      document.removeEventListener('wheel', onPointer, capture)
      document.removeEventListener('keydown', onKey, capture)
      document.removeEventListener('click', onClick, capture)
      document.removeEventListener('scroll', onScroll, capture)
    }
  }, [])
}
