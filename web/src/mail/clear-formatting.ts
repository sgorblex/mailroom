import type { Editor } from '@tiptap/react'

import { dropLook } from './drop-look.ts'
import { declarations, SPACING } from './kept-style.ts'

/** What a block around the text gives it; of a table's own, only its size. */
const OF_TEXT = /^(?:color|font-size|text-align|text-indent|line-height)$/

/**
 * The selected text, or the line at the cursor, as text typed anew: no heading, no bold or colour,
 * no alignment. Its links stay, as links do by default, and so do its lists, its table and the
 * space around its lines.
 */
export function clearFormatting({ state, view }: Editor): void {
  const { selection, schema, tr } = state
  const paragraph = schema.nodes['paragraph']
  for (const { $from, $to } of selection.ranges) {
    const from = selection.empty ? $from.start() : $from.pos
    const to = selection.empty ? $from.end() : $to.pos
    state.doc.nodesBetween(from, to, (node, pos) => {
      for (const mark of node.marks) {
        const [start, end] = [Math.max(from, pos), Math.min(to, pos + node.nodeSize)]
        tr.removeMark(start, end, mark)
        if (mark.type.name === 'link') {
          tr.addMark(start, end, mark.type.create({ ...mark.attrs, look: null }))
        }
      }
    })
    dropLook(tr, from, to, (property, { attrs }) => ('look' in attrs ? OF_TEXT.test(property) : property === 'font-size'))
    if (paragraph !== undefined) {
      tr.setBlockType(from, to, paragraph, ({ attrs }) => ({
        look: declarations(attrs['look'] as string)
          .filter((declaration) => SPACING.test(declaration.slice(0, declaration.indexOf(':'))))
          .join('; '),
        dir: attrs['dir'] as unknown,
      }))
    }
  }
  view.dispatch(tr.setStoredMarks([]).scrollIntoView())
}
