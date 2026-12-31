import type { Node as DocNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'

import { declarations } from './kept-style.ts'

const nameOf = (declaration: string): string => declaration.slice(0, declaration.indexOf(':'))

/** The declarations `node` holds of its own, and the attribute they are in; `null` for a node without one. */
function styleOf(node: DocNode): { attribute: 'look' | 'style' | null; held: string[] } {
  const attribute = 'look' in node.attrs ? 'look' : 'style' in node.attrs ? 'style' : null
  return { attribute, held: attribute === null ? [] : declarations(node.attrs[attribute] as string | null) }
}

/** Whether `node` can say `property` for what is in it: of the blocks, only a list its colour, which its marks have. */
function holds(node: DocNode, property: string): boolean {
  return property === 'color' ? /^(?:listItem|bulletList|orderedList)$/.test(node.type.name) : styleOf(node).attribute !== null && !node.isAtom
}

function restyle(tr: Transaction, pos: number, node: DocNode, attribute: 'look' | 'style' | null, held: string[]): void {
  if (attribute === null) {
    return
  }
  tr.setNodeMarkup(pos, null, { ...node.attrs, [attribute]: held.length > 0 || attribute === 'look' ? held.join('; ') : null })
}

/**
 * Takes the properties `dropped` names from the blocks around and in `from` to `to`, whose text
 * would have them still; the blocks beside those keep them, as their own.
 */
export function dropLook(tr: Transaction, from: number, to: number, dropped: (property: string, node: DocNode) => boolean): void {
  const visit = (parent: DocNode, start: number, given: string[]): void => {
    parent.forEach((child, offset) => {
      const pos = start + offset
      const { attribute, held } = styleOf(child)
      const own = held.map(nameOf)
      if (/^table(?:Row|Cell|Header)$/.test(child.type.name) && child.attrs['align'] != null) {
        own.push('text-align')
      }
      if (pos + child.nodeSize <= from || pos >= to) {
        const missing = given.filter((declaration) => holds(child, nameOf(declaration)) && !own.includes(nameOf(declaration)))
        if (missing.length > 0) {
          restyle(tr, pos, child, attribute, [...held, ...missing])
        }
        return
      }
      const taken = held.filter((declaration) => dropped(nameOf(declaration), child))
      if (taken.length > 0) {
        restyle(tr, pos, child, attribute, held.filter((declaration) => !taken.includes(declaration)))
      }
      if (!child.isTextblock) {
        visit(child, pos + 1, [...given.filter((declaration) => !own.includes(nameOf(declaration))), ...taken])
      }
    })
  }
  visit(tr.doc, 0, [])
}
