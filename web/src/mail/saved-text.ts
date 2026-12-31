import type { Editor } from '@tiptap/react'
import { DOMParser, type Fragment } from '@tiptap/pm/model'
import { NodeSelection, Selection, type Transaction } from '@tiptap/pm/state'

import { withOwnLooks } from './look-marks.ts'

/** Puts `content`, blocks of its own, at the cursor: in place of a blank line, beside the line when at its start or end, else between its halves. Where it ends. */
function insertBlocks(tr: Transaction, content: Fragment): number {
  const { $from } = tr.selection
  const { parent, parentOffset } = $from
  const steps = tr.steps.length
  if (parent.isTextblock && parent.content.size === 0) {
    const { firstChild: list } = content
    // A list in an empty item of one of its kind goes on with it.
    const goesOn = content.childCount === 1 && $from.depth > 2 && $from.node(-1).childCount === 1 && list?.type.name.endsWith('List') === true && list.type === $from.node(-2).type
    const depth = goesOn ? $from.depth - 1 : $from.depth
    const after = $from.after(depth)
    return tr.replaceWith($from.before(depth), after, goesOn ? list.content : content).mapping.slice(steps).map(after)
  }
  let at = $from.pos
  if (parent.isTextblock) {
    if (parentOffset === 0) {
      at = $from.before()
    } else if (parentOffset === parent.content.size) {
      at = $from.after()
    } else {
      tr.split(at)
      at += 1
    }
  }
  const inserted = tr.steps.length
  return tr.insert(at, content).mapping.slice(inserted).map(at)
}

/** A saved text's `html` in place of the text selected, or at the cursor, which ends up after it: one of a single paragraph goes in the line. */
export function insertSavedText({ state, view }: Editor, html: string): void {
  const page = new window.DOMParser().parseFromString(withOwnLooks(html), 'text/html')
  const { content, firstChild } = DOMParser.fromSchema(state.schema).parse(page.body)
  const { tr } = state
  if (state.selection instanceof NodeSelection) {
    // An image selected stays, as when another is added.
    tr.setSelection(Selection.near(tr.doc.resolve(state.selection.to)))
  } else {
    tr.deleteSelection()
  }
  const { from, $from } = tr.selection
  let end: number
  if (content.childCount === 1 && firstChild?.type.name === 'paragraph' && $from.parent.isTextblock) {
    tr.insert(from, firstChild.content)
    end = from + firstChild.content.size
  } else {
    end = insertBlocks(tr, content)
  }
  let cursor = Selection.near(tr.doc.resolve(end), -1)
  if (cursor instanceof NodeSelection && cursor.node.isBlock) {
    // After a line across the message: what is typed next would take its place.
    if (tr.doc.resolve(end).nodeAfter?.isTextblock !== true) {
      tr.insert(end, state.schema.node('paragraph'))
    }
    cursor = Selection.near(tr.doc.resolve(end + 1))
  }
  view.dispatch(tr.setSelection(cursor).scrollIntoView())
}
