import type { Editor } from '@tiptap/react'
import type { Node as DocNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'

/** `block` below the line at the cursor, or in place of a blank one, with a line below it to go on from; the cursor `in` it or there. */
export function insertBlock({ state, view }: Editor, block: DocNode, cursor: 'in' | 'below'): void {
  const { $to } = state.selection
  const line = $to.parent.isTextblock
  const from = line ? ($to.parent.content.size === 0 ? $to.before() : $to.after()) : $to.pos
  const tr = state.tr.replaceWith(from, line ? $to.after() : from, block)
  const below = from + block.nodeSize
  if (tr.doc.resolve(below).nodeAfter?.isTextblock !== true) {
    tr.insert(below, state.schema.node('paragraph'))
  }
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(cursor === 'in' ? from + 1 : below))).scrollIntoView())
}
