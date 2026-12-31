import { Mark, type Extensions, type MarkConfig } from '@tiptap/react'

import { isEditable } from './editable.ts'
import { FONT, PLAIN_VALUE } from './kept-style.ts'
import { pageHtml } from './page-html.ts'
import { HIGHLIGHT_INK, hexColour, isHighlight } from './palette.ts'
import { SIGNATURE_MARK } from './signature.ts'

/** What an element's own text can be, as against a block with a background. */
const INLINE = ['span', 'font', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'mark']

/** Colours that are those of the text around, which has its own. */
const OF_AROUND = /^(?:inherit|unset|revert|currentcolor)$/i

/** A colour as the browser reads it, but one the page's own style sheet gives. */
function plainColour(value: string | null): string | null {
  return value !== null && value !== '' && PLAIN_VALUE.test(value) && !OF_AROUND.test(value) && !/var\(/i.test(value) ? hexColour(value) : null
}

/** One property of the text's look, as a `<span>` of its own. */
function lookMark(name: string, property: string, priority: number, parseHTML: MarkConfig['parseHTML']): Mark {
  return Mark.create({
    name,
    priority,
    addAttributes: () => ({ value: { default: null, rendered: false } }),
    parseHTML,
    renderHTML: ({ mark }) => {
      const value = String(mark.attrs['value'])
      const ink = name === 'highlight' && isHighlight(value) ? `; color: ${HIGHLIGHT_INK}` : ''
      return ['span', { style: `${property}: ${value}${ink}` }, 0]
    },
  })
}

const valued = (value: string | null): { value: string } | false => (value === null ? false : { value })

/** The size `<font size>` gives. */
const FONT_SIZES = ['x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large']

/**
 * The colours, sizes and fonts of a message's text. Text takes them from whatever it is in, as it
 * does in a page, but for the background, which only an element of the text gives it. Written from
 * the outside in: a background as high as its text, and lines the colour of theirs.
 */
export const lookMarks: Extensions = [
  lookMark('textSize', 'font-size', 113, () => [
    { style: 'font-size', getAttrs: (value) => valued(PLAIN_VALUE.test(value) && !OF_AROUND.test(value) ? value : null) },
    { tag: 'font[size]', consuming: false, getAttrs: (element: HTMLElement) => valued(FONT_SIZES[Number(element.getAttribute('size')) - 1] ?? null) },
  ]),
  lookMark('textFont', 'font-family', 112, () => [
    { style: 'font-family', getAttrs: (value) => valued(FONT.test(value) && !OF_AROUND.test(value) ? value : null) },
    { tag: 'font[face]', consuming: false, getAttrs: (element: HTMLElement) => valued(FONT.test(element.getAttribute('face') ?? '') ? element.getAttribute('face') : null) },
  ]),
  lookMark('highlight', 'background-color', 111, () => [
    {
      tag: INLINE.map((tag) => `${tag}[style*="background"]`).join(', '),
      consuming: false,
      getAttrs: (element: HTMLElement) => valued(plainColour(element.style.backgroundColor)),
    },
  ]),
  lookMark('textColour', 'color', 110, () => [
    // A link's own, or a highlight's, inside text of another (`withOwnLooks`).
    { style: 'color=linktext', clearMark: (mark) => mark.type.name === 'textColour' },
    { style: 'color', getAttrs: (value) => valued(plainColour(value)) },
    { tag: 'font[color]', consuming: false, getAttrs: (element: HTMLElement) => valued(plainColour(element.getAttribute('color'))) },
  ]),
]

const COLOURED = '[style*="color"], font[color]'
/** The sizes headings have by default, of the text's. */
const HEADING_SIZES: Record<string, number> = { H1: 2, H2: 1.5, H3: 1.17, H4: 1, H5: 0.83, H6: 0.67 }

/** Where `<center>` or a block's `align` puts `table`; `null` for where it starts. */
function placeOf(table: Element): 'center' | 'right' | null {
  const around = table.parentElement?.closest('center, div[align], td, th')
  const side = around?.tagName === 'CENTER' ? 'center' : around?.tagName === 'DIV' ? around.getAttribute('align')?.toLowerCase() : null
  return side === 'center' || side === 'right' ? side : null
}

/**
 * `html` with four looks said as the editor reads them, on the text itself: a link that names no
 * colour has a link's, not that of the text around it, and a heading's size in proportion to that
 * text is one to the heading's default. What a highlight of the palette is written with is no colour
 * the text was given. A table that what it is in puts in the middle or on the right is there
 * itself, as `text-align` would not have it. A signature kept as it is stays so.
 */
export function withOwnLooks(html: string): string {
  if (!(/color|font-size/i.test(html) && /<(?:a|h\d|span)\s/i.test(html)) && !/<table/i.test(html)) {
    return html
  }
  const { body } = new window.DOMParser().parseFromString(html, 'text/html')
  const kept = Array.from(body.querySelectorAll(`[${SIGNATURE_MARK}]`)).filter((block) => !isEditable(block.innerHTML))
  for (const table of body.querySelectorAll<HTMLElement>('table:not([align])')) {
    const side = placeOf(table)
    if (side !== null && !table.style.cssText.includes('margin') && !kept.some((block) => block.contains(table))) {
      if (side === 'center') {
        table.setAttribute('align', side)
      } else {
        table.style.marginLeft = 'auto'
      }
    }
  }
  for (const element of body.querySelectorAll<HTMLElement>('a, h1, h2, h3, h4, h5, h6, span')) {
    if (kept.some((block) => block.contains(element))) {
      continue
    }
    const { style, tagName } = element
    const [, size, unit] = /^([\d.]+)(em|%)$/.exec(style.fontSize) ?? []
    const own = tagName === 'A' ? style.color === '' && element.closest(COLOURED) !== null : isHighlight(hexColour(style.backgroundColor)) && hexColour(style.color) === HIGHLIGHT_INK
    if (own) {
      style.color = 'linktext'
    } else if (size !== undefined && HEADING_SIZES[tagName] !== undefined) {
      style.fontSize = `${String(Number((Number(size) / (unit === '%' ? 100 : 1) / HEADING_SIZES[tagName]).toFixed(3)))}em`
    }
  }
  return pageHtml(body)
}

/** The most the channels of a grey differ by, on the scale each way to write a colour has. */
const GREYNESS: [RegExp, number, (parts: number[]) => number][] = [
  [/^rgba?\(/, 48, (parts) => Math.max(...parts) - Math.min(...parts)],
  [/^color\(/, 0.19, (parts) => Math.max(...parts) - Math.min(...parts)],
  [/^oklch\(/, 0.04, ([, chroma = 0]) => chroma],
  [/^lch\(/, 10, ([, chroma = 0]) => chroma],
  [/^oklab\(/, 0.04, ([, a = 0, b = 0]) => Math.hypot(a, b)],
  [/^lab\(/, 10, ([, a = 0, b = 0]) => Math.hypot(a, b)],
]

/** Whether `value`, as the browser gives it, is a grey, black or white, or close to: what most pages write in. */
function isNeutral(value: string): boolean {
  const notation = GREYNESS.find(([start]) => start.test(value))
  if (notation === undefined) {
    return /^(?:black|white|silver|\w*gr[ae]y|whitesmoke|transparent|inherit|unset|initial|currentcolor|windowtext|canvastext)$/i.test(value)
  }
  const [, most, spread] = notation
  const parts = value.replace(/^[^(]*\((?:[a-z][\w-]* )?/, '').split('/')[0]?.match(/-?[\d.]+/g)?.slice(0, 3).map(Number) ?? []
  return spread(parts) < most
}

/** A `<font color>` as the browser reads it. */
function fontColour(font: Element): string {
  const probe = document.createElement('i')
  probe.style.color = font.getAttribute('color') ?? ''
  return probe.style.color
}

/**
 * Pasted HTML without the look of the page it is from, which browsers write on every element: the
 * sizes and fonts, and the colours but for those meant to stand out and those on a background that
 * is. A table's cells keep theirs, and what is copied from the editor all of it.
 */
export function withoutPageLook(html: string): string {
  if (html.includes('data-pm-slice') || !/style|<font/i.test(html)) {
    return html
  }
  const page = new window.DOMParser().parseFromString(html, 'text/html')
  const elements = page.body.querySelectorAll<HTMLElement>('[style], font')
  for (const { style, tagName } of elements) {
    if (isNeutral(style.backgroundColor) || !/^(?:SPAN|FONT|B|STRONG|I|EM|U|S|MARK|TABLE|TR|TD|TH)$/.test(tagName)) {
      style.removeProperty('background-color')
    }
  }
  for (const element of elements) {
    const { style } = element
    for (const property of ['font-size', 'font-family', 'font', 'line-height']) {
      style.removeProperty(property)
    }
    if (element.closest('[style*="background-color"], [bgcolor]') === null) {
      if (isNeutral(style.color) || element.tagName === 'A') {
        style.removeProperty('color')
      }
      if (isNeutral(fontColour(element))) {
        element.removeAttribute('color')
      }
    }
    element.removeAttribute('size')
    element.removeAttribute('face')
    if (style.length === 0) {
      element.removeAttribute('style')
    }
  }
  return pageHtml(page.body)
}
