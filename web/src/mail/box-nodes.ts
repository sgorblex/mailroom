import { Mark, Node, type Extensions } from '@tiptap/react'

import { BLOCK_STYLE, keptStyle, PRE_STYLE } from './kept-style.ts'
import { SIGNATURE_MARK } from './signature.ts'
import { BLOCK_TAGS, lookOf, styled } from './spacing.ts'

/** The elements that are only a box around what they hold. */
export const BOXES = ['div', 'center', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'figure']

/** Whether `element` is a line of text, as many clients write one, not a box around others. */
function isLine(element: Element): boolean {
  return element.querySelector(BLOCK_TAGS) === null
}

/** What `element` looks like as a box; `''` for nothing. */
function boxLook(element: Element): string {
  const look = lookOf(element, BLOCK_STYLE)
  return element.tagName === 'CENTER' && !look.includes('text-align') ? [look, 'text-align: center'].filter(Boolean).join('; ') : look
}

/** The direction `element` gives its text, where the text around it has another. */
function ownDir(element: HTMLElement): 'ltr' | 'rtl' | null {
  if (element.dir === 'rtl') {
    return 'rtl'
  }
  return element.dir === 'ltr' && element.parentElement?.closest('[dir="rtl"]') != null ? 'ltr' : null
}

/** Whether `element` says anything of its own; a signature's block has rules of its own. */
function isBox(element: HTMLElement): boolean {
  return !element.hasAttribute(SIGNATURE_MARK) && (boxLook(element) !== '' || ownDir(element) !== null)
}

/** `look` of a `<div>`, which has no space around it unless it says so, for a paragraph. */
function withoutSpace(look: string): string {
  return /(?:^|; )margin:/.test(look) ? look : ['margin: 0', look].filter(Boolean).join('; ')
}

/**
 * The markup other mail clients write that the editor never does. A `<div>` that says nothing of
 * its own is no more than its lines; one that has a look is a paragraph or, around other blocks, a
 * box.
 */
export const boxNodes: Extensions = [
  Node.create({
    name: 'box',
    group: 'block',
    content: 'block+',
    defining: true,
    addAttributes: () => ({ look: { default: '', parseHTML: boxLook, renderHTML: ({ look }) => styled(look) } }),
    // After the signature's own rules for its block.
    parseHTML: () => [{ tag: BOXES.join(', '), priority: 40, getAttrs: (element) => (isBox(element) && !isLine(element) ? null : false) }],
    renderHTML: ({ HTMLAttributes }) => ['div', HTMLAttributes, 0],
  }),
  // No node of its own: only the rules that read others' markup as the editor's.
  Node.create({
    name: 'otherMarkup',
    parseHTML: () => [
      {
        tag: BOXES.join(', '),
        node: 'paragraph',
        priority: 40,
        getAttrs: (element) => (isBox(element) && isLine(element) ? { look: withoutSpace(boxLook(element)), dir: ownDir(element) } : false),
      },
      { tag: 'ins', mark: 'underline' },
      { tag: 'cite, dfn, var', mark: 'italic' },
      { tag: 'code, tt, kbd, samp', mark: 'textFont', attrs: { value: 'monospace' } },
      { tag: 'big', mark: 'textSize', attrs: { value: 'larger' } },
      { tag: 'small', mark: 'textSize', attrs: { value: 'smaller' } },
      { tag: 'mark:not([style*="background"])', mark: 'highlight', attrs: { value: '#ffff00' } },
    ],
  }),
  // Text as it was typed, spaces and lines too, such as a plain message quoted.
  Node.create({
    name: 'preformatted',
    group: 'block',
    content: 'inline*',
    whitespace: 'pre',
    defining: true,
    addAttributes: () => ({
      look: { default: '', parseHTML: (element: HTMLElement) => keptStyle(element, PRE_STYLE) ?? '', renderHTML: ({ look }) => styled(look) },
    }),
    parseHTML: () => [{ tag: 'pre', preserveWhitespace: 'full' }],
    renderHTML: ({ HTMLAttributes }) => ['pre', HTMLAttributes, 0],
    addKeyboardShortcuts() {
      return { Enter: () => this.editor.isActive(this.name) && this.editor.commands.insertContent({ type: 'text', text: '\n' }) }
    },
  }),
  ...['sub', 'sup'].map((name) => Mark.create({ name, parseHTML: () => [{ tag: name }], renderHTML: () => [name, 0] })),
]
