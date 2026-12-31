import type { Command, Extensions } from '@tiptap/react'
import Heading from '@tiptap/extension-heading'
import { ListItem } from '@tiptap/extension-list'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Underline from '@tiptap/extension-underline'

import { boxNodes } from './box-nodes.ts'
import { keptStyle, LINK_STYLE } from './kept-style.ts'
import { lookMarks } from './look-marks.ts'
import { SAFE_LINK } from './rich-text.ts'
import { spacing } from './spacing.ts'
import { tableNodes } from './table-nodes.ts'

/** The headings offered, of the six a message may hold: beyond them they look like the text. */
export const HEADINGS = [1, 2, 3] as const

/** Makes the selected lines headings of a level, `null` for normal text; each keeps its own spacing and look. */
export const asHeading =
  (level: (typeof HEADINGS)[number] | null): Command =>
  ({ tr, state, dispatch }) => {
    const type = state.schema.nodes[level === null ? 'paragraph' : 'heading']
    if (type === undefined) return false
    if (dispatch !== undefined) {
      const steps = tr.steps.length
      for (const { $from, $to } of tr.selection.ranges) {
        const mapping = tr.mapping.slice(steps)
        tr.setBlockType(mapping.map($from.pos), mapping.map($to.pos), type, (line) => ({ ...line.attrs, level }))
      }
    }
    return true
  }

/** A link's look; of its colour only that it has the text's around it, as any other is the text's own (`look-marks.ts`). */
function linkLook(link: HTMLElement): string | null {
  const look = [keptStyle(link, LINK_STYLE), link.style.color === 'inherit' ? 'color: inherit' : null].filter((each) => each !== null)
  return look.length > 0 ? look.join('; ') : null
}

/** What the text of a message is made of, but for its images and signature. */
export const bodyNodes: Extensions = [
  StarterKit.configure({
    link: false,
    underline: false,
    heading: false,
    listItem: false,
    code: false,
    codeBlock: false,
    // It would change a reply's body before anything is typed.
    trailingNode: false,
  }),
  Heading.extend({
    // A line may start with a # of its own.
    addInputRules: () => [],
    addKeyboardShortcuts() {
      const toggle = (level: (typeof HEADINGS)[number]) => () => this.editor.commands.command(asHeading(this.editor.isActive('heading', { level }) ? null : level))
      return Object.fromEntries(HEADINGS.map((level) => [`Mod-Alt-${String(level)}`, toggle(level)]))
    },
  }),
  // An item may start with a heading or a list: the library's would put an empty line above it.
  ListItem.extend({ content: 'block+' }),
  Underline,
  Link.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        look: { default: null, parseHTML: linkLook, renderHTML: ({ look }) => (look === null ? {} : { style: String(look) }) },
      }
    },
  }).configure({
    openOnClick: false,
    defaultProtocol: 'https',
    isAllowedUri: (url, { defaultValidate }) => defaultValidate(url) && SAFE_LINK.test(url),
  }),
  ...tableNodes,
  ...spacing,
  ...lookMarks,
  ...boxNodes,
]
