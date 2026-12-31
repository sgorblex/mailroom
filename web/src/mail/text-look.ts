import type { Command, Editor } from '@tiptap/react'
import type { ResolvedPos } from '@tiptap/pm/model'

import { dropLook } from './drop-look.ts'
import { TEXT_SIZES } from './palette.ts'

export type TextSize = keyof typeof TEXT_SIZES
export type Alignment = 'left' | 'center' | 'right'

/** The size offered that the text at the cursor has; `null` for another, `normal` for none. */
export function textSize(editor: Editor): TextSize | 'normal' | null {
  const value = editor.getAttributes('textSize')['value'] as unknown
  return value === undefined ? 'normal' : ((Object.keys(TEXT_SIZES) as TextSize[]).find((size) => TEXT_SIZES[size] === value && editor.isActive('textSize', { value })) ?? null)
}

/** The one of `values` that all the text selected has as its `mark`; `null` for none, or for some of it only. */
export function commonValue(editor: Editor, mark: 'textColour' | 'highlight', values: Record<string, string>): string | null {
  return Object.values(values).find((value) => editor.isActive(mark, { value })) ?? null
}

/** Takes what `property` names from the blocks the selected text is in, which it would have still without its marks. */
export const withoutBlockLook =
  (property: RegExp): Command =>
  ({ tr }) => {
    if (!tr.selection.empty) {
      for (const { $from, $to } of tr.selection.ranges) {
        dropLook(tr, $from.pos, $to.pos, (name, { attrs }) => property.test(name) && ('look' in attrs || name !== 'background-color'))
      }
    }
    return true
  }

const ALIGNED = /(?:^|; )text-align: (\w+)/

/** The alignment the block at `depth` of `$at` says for itself. */
function ownAlignment($at: ResolvedPos, depth: number): string | null {
  const { attrs, type } = $at.node(depth)
  const said = ALIGNED.exec(String(attrs['look'] ?? attrs['style'] ?? ''))?.[1]
  // A table's own `align` places the table.
  const align = type.name === 'table' ? null : (attrs['align'] as string | null | undefined)
  return said ?? align ?? (type.name === 'tableHeader' ? 'center' : null)
}

/** What the text of the block at `depth` is aligned to, by itself or by what it is in. */
function alignmentAt($at: ResolvedPos, depth: number): string {
  for (let at = depth; at > 0; at -= 1) {
    const own = ownAlignment($at, at)
    if (own !== null) {
      return own
    }
  }
  return start($at)
}

/** Where a line starts, in the direction it is written in. */
function start($at: ResolvedPos): Alignment {
  for (let at = $at.depth; at > 0; at -= 1) {
    const dir = $at.node(at).attrs['dir'] as unknown
    if (dir === 'rtl' || dir === 'ltr') {
      return dir === 'rtl' ? 'right' : 'left'
    }
  }
  return 'left'
}

export function alignment({ state }: Editor): string {
  const { $from } = state.selection
  return alignmentAt($from, $from.depth)
}

/** Aligns the lines selected, or the one at the cursor; where they are anyway says nothing. */
export function align({ state, view }: Editor, to: Alignment): void {
  const { tr, doc, selection } = state
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.isTextblock) {
        const $line = doc.resolve(pos + 1)
        const others = String(node.attrs['look'])
          .split('; ')
          .filter((declaration) => declaration !== '' && !declaration.startsWith('text-align'))
        const said = alignmentAt($line, $line.depth - 1) === to ? [] : [`text-align: ${to}`]
        tr.setNodeMarkup(pos, null, { ...node.attrs, look: [...others, ...said].join('; ') })
      }
    })
  }
  view.dispatch(tr)
}
