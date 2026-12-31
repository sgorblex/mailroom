/**
 * The colours the rich editor offers, each readable on white paper, on its highlights and, turned
 * over as a dark theme shows them (`index.css`), on a dark page: `src/theme/contrast.node.test.ts`
 * checks them.
 */
export const TEXT_COLOURS = { red: '#b91c1c', orange: '#b45309', green: '#15803d', blue: '#1d4ed8', purple: '#7e22ce', grey: '#6b7280' } as const
export const HIGHLIGHTS = { yellow: '#fef08a', green: '#d1fae5', blue: '#dbeafe', pink: '#fce7f3' } as const

/** The text's colour on a highlight, which says it: a mail client's dark mode may turn over the text alone. */
export const HIGHLIGHT_INK = '#1a1b1c'

/** The sizes offered beside the message's own, in proportion to it. */
export const TEXT_SIZES = { small: '0.85em', large: '1.3em' } as const

/** `rgb(1, 2, 3)`, as a browser writes a colour, as `#010203`; another as it is. */
export function hexColour(value: string): string {
  const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)?.slice(1)
  return parts === undefined ? value : `#${parts.map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`
}

export function isHighlight(value: string): boolean {
  return Object.values<string>(HIGHLIGHTS).includes(value)
}
