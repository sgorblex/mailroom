import { Extension, Node, type Extensions } from '@tiptap/react'
import { Fragment, Slice, type ResolvedPos } from '@tiptap/pm/model'

import { BLOCK_STYLE, keptStyle, LINE_STYLE, LIST_STYLE } from './kept-style.ts'

/** What the editor writes itself has no space around it: Enter is the next line, a blank line an empty paragraph. */
export const NO_SPACE = 'margin: 0'
/** A quote made here: a line beside it, for whoever gets it too. */
const QUOTE = 'margin: 0 0 0 8px; border-left: 2px solid #ccc; padding-left: 12px'

/** The look `element` asks for, `''` for what a mail client gives it by default: `allowed` of its style, its `align` with it. */
export function lookOf(element: Element, allowed: RegExp): string {
  const style = keptStyle(element, allowed) ?? ''
  const align = element.getAttribute('align') ?? ''
  return ALIGN.test(align) && !style.includes('text-align') ? [style, `text-align: ${align.toLowerCase()}`].filter(Boolean).join('; ') : style
}

/** An empty paragraph or heading has no space around it, whatever it is by default. */
function isBare(element: Element): boolean {
  return /^(?:P|H[1-6])$/.test(element.tagName) && element.childNodes.length === 0 && !element.hasAttribute('style')
}

export const styled = (style: unknown): Record<string, string> => (style === '' ? {} : { style: String(style) })

/** What `align` may say of a block's text. */
export const ALIGN = /^(?:left|right|center|justify)$/i

/** The elements that start a line of their own. */
export const BLOCK_TAGS =
  'p, div, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, table, tbody, thead, tfoot, tr, td, th, hr, pre, dl, dt, dd, section, article, header, footer, main, aside, nav, address, center, figure, body'

/** Whether nothing follows `element` on its line, its block ending or another starting there: a `<br>` then adds no line. */
export function endsLine(element: Element): boolean {
  for (let next = element.nextSibling; next !== null; next = next.nextSibling) {
    if (next instanceof Element) {
      return next.matches(BLOCK_TAGS)
    }
    // Spaces between tags show nothing; a non-breaking one does.
    if (next.nodeType === window.Node.TEXT_NODE && /[^ \t\r\n\f]/.test(next.nodeValue ?? '')) {
      return false
    }
  }
  const { parentElement } = element
  return parentElement === null || parentElement.matches(BLOCK_TAGS) || endsLine(parentElement)
}

/**
 * The space between the lines and blocks of a message, shown as whoever gets it sees it
 * (`rich-body.css`) and written out (`saved-html.ts`) as shown: what it came with stays, an edit or
 * not, and what is written here has none. A block keeps the rest of its look with it: its
 * alignment, its background, its lines.
 */
export const spacing: Extensions = [
  Extension.create({
    name: 'spacing',
    addGlobalAttributes: () => [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          look: {
            default: NO_SPACE,
            parseHTML: (element) => (isBare(element) ? NO_SPACE : lookOf(element, BLOCK_STYLE)),
            renderHTML: ({ look }) => styled(look),
          },
        },
      },
      {
        types: ['bulletList', 'orderedList'],
        attributes: { look: { default: NO_SPACE, parseHTML: (element) => lookOf(element, LIST_STYLE), renderHTML: ({ look }) => styled(look) } },
      },
      {
        types: ['listItem'],
        attributes: { look: { default: '', parseHTML: (element) => lookOf(element, LIST_STYLE), renderHTML: ({ look }) => styled(look) } },
      },
      {
        types: ['blockquote'],
        attributes: {
          look: { default: QUOTE, parseHTML: (element) => lookOf(element, BLOCK_STYLE), renderHTML: ({ look }) => styled(look) },
          // A reply's quote stays a cite, as mail clients mark one.
          type: { default: null, parseHTML: (element) => (element.getAttribute('type') === 'cite' ? 'cite' : null) },
        },
      },
      {
        types: ['horizontalRule'],
        attributes: {
          look: { default: '', parseHTML: (element) => keptStyle(element, LINE_STYLE) ?? '', renderHTML: ({ look }) => styled(look) },
          width: { default: null },
          align: { default: null },
        },
      },
      {
        types: ['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'box', 'preformatted'],
        attributes: { dir: { default: null, parseHTML: (element) => (/^(?:ltr|rtl)$/.test(element.dir) ? element.dir : null) } },
      },
    ],
  }),
  // No node of its own: only the rule that a `<br>` ending a line is no line more.
  Node.create({
    name: 'lineEnd',
    parseHTML: () => [{ tag: 'br', priority: 60, ignore: true, getAttrs: (element) => (endsLine(element) ? null : false) }],
  }),
  // Nor of this one: an empty paragraph shows nothing in a message quoted, and would be a line here.
  Node.create({
    name: 'emptyLine',
    parseHTML: () => [
      {
        tag: 'blockquote p',
        priority: 60,
        ignore: true,
        getAttrs: (element) => (element.children.length === 0 && !/[^ \t\r\n\f]/.test(element.textContent) && !isCopied(element) ? null : false),
      },
    ],
  }),
]

/** Whether an editor copied what `element` is in: a blank line is a paragraph with nothing in it there. */
function isCopied(element: Element): boolean {
  const root = element.getRootNode()
  return (root instanceof window.Element || root instanceof window.Document) && root.querySelector('[data-pm-slice]') !== null
}

/** Pasted text, a paragraph a line, the blank ones too. */
export function linesOf(text: string, context: ResolvedPos): Slice {
  const { schema } = context.doc.type
  const marks = context.marks()
  const lines = text.split(/\r\n?|\n/).map((line) => schema.node('paragraph', null, line === '' ? [] : schema.text(line, marks)))
  return new Slice(Fragment.from(lines), 1, 1)
}
