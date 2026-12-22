import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** How many of its first quick actions the message's action bar keeps over Reply all and Forward. */
export const KEPT_QUICK_ACTIONS = 4

/**
 * The order the message's action bar gives its actions up to its More menu when they do not fit
 * on one row, first first, for its `quick` actions in the user's order: those after the first
 * `KEPT_QUICK_ACTIONS`, last first, then Reply all and Forward, then the first ones, last first, on
 * a bar too narrow even for those. Reply and the More button itself always stay.
 */
export function messageOverflowOrder(quick: readonly string[]): string[] {
  return [...quick.slice(KEPT_QUICK_ACTIONS).reverse(), 'replyAll', 'forward', ...quick.slice(0, KEPT_QUICK_ACTIONS).reverse()]
}

/** One thing on the bar, in its order: an action's button (by its id) or a fixed part (anything else). */
export interface BarItem {
  id: string
  width: number
}

/**
 * The ids of the actions that go to the More menu for `items` to fit in `room` pixels, `gap` apart:
 * none when they all fit, else as few as will do, taken in `order`.
 */
export function overflowingActions(
  items: readonly BarItem[],
  room: number,
  gap: number,
  order: readonly string[],
): Set<string> {
  const out = new Set<string>()
  const width = (shown: readonly BarItem[]): number =>
    shown.reduce((sum, item) => sum + item.width, 0) + gap * Math.max(0, shown.length - 1)
  let shown = items
  for (const id of order) {
    if (width(shown) <= room) {
      break
    }
    if (shown.some((item) => item.id === id)) {
      out.add(id)
      shown = shown.filter((item) => item.id !== id)
    }
  }
  return out
}

const NONE: ReadonlySet<string> = new Set()

function sameSet(one: ReadonlySet<string>, other: ReadonlySet<string>): boolean {
  return one.size === other.size && [...one].every((id) => other.has(id))
}

/**
 * The actions of the bar `row` that go to its More menu for the rest to fit on one row (see
 * `overflowingActions`), measured again as the row changes width and as `listed` (its actions, by
 * id) changes. A hidden button counts at the width it had when last shown. None until laid out.
 * Docked (at the foot of the screen or its pane) or not, its buttons take other widths: on changing, all
 * show again to be measured anew. They go in `order`, which keeps its identity while it is the same.
 */
export function useOverflow(
  row: RefObject<HTMLElement | null>,
  listed: string,
  docked: boolean,
  order: readonly string[],
): ReadonlySet<string> {
  const [overflow, setOverflow] = useState<ReadonlySet<string>>(NONE)
  const [measuredDocked, setMeasuredDocked] = useState(docked)
  if (measuredDocked !== docked) {
    setMeasuredDocked(docked)
    setOverflow(NONE)
  }
  const widths = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const element = row.current
    if (element === null || typeof ResizeObserver === 'undefined') {
      return
    }
    const fit = (): void => {
      const items: BarItem[] = [...element.children].flatMap((child, index) => {
        if (!(child instanceof HTMLElement)) {
          return []
        }
        const id = child.dataset['action'] ?? `fixed ${String(index)}`
        if (!child.hidden) {
          // The separator's room is mostly its margins. An auto margin (`data-slack`) reads as the room
          // left over, which is there for the actions.
          const style = getComputedStyle(child)
          const margins =
            child.dataset['slack'] === undefined
              ? (Number.parseFloat(style.marginLeft) || 0) + (Number.parseFloat(style.marginRight) || 0)
              : 0
          widths.current.set(id, child.offsetWidth + margins)
        }
        return [{ id, width: widths.current.get(id) ?? 0 }]
      })
      const gap = Number.parseFloat(getComputedStyle(element).columnGap)
      const next = element.clientWidth > 0 ? overflowingActions(items, element.clientWidth, Number.isNaN(gap) ? 0 : gap, order) : NONE
      setOverflow((current) => (sameSet(current, next) ? current : next))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [row, listed, docked, order])
  return overflow
}
