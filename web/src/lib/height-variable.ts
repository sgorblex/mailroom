import type { RefCallback } from 'react'

/** The element each variable follows now: an element going away removes it only while it is still that one. */
const owners = new Map<string, HTMLElement>()

/**
 * A ref callback keeping the CSS variable `variable` on the root element at its element's height,
 * followed as it changes (a bar that wraps on a narrow window, one hidden) and removed with the
 * element, unless another element has taken the variable over meanwhile. Made once, at module level, so the ref stays the same from render to render.
 */
export function heightVariable(variable: `--${string}`): RefCallback<HTMLElement> {
  return (element) => {
    if (element === null) {
      return
    }
    const root = document.documentElement
    owners.set(variable, element)
    const measure = (): void => {
      root.style.setProperty(variable, `${String(element.offsetHeight)}px`)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      if (owners.get(variable) === element) {
        owners.delete(variable)
        root.style.removeProperty(variable)
      }
    }
  }
}
