import { type Attribute, type Extensions } from '@tiptap/react'
import { DOMSerializer, type DOMOutputSpec, type Node as DocNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, TextSelection, type EditorState, type PluginSpec } from '@tiptap/pm/state'
import { CellSelection, TableMap, tableEditing } from '@tiptap/pm/tables'
import { TableCell } from '@tiptap/extension-table/cell'
import { TableHeader } from '@tiptap/extension-table/header'
import { TableRow } from '@tiptap/extension-table/row'
import { Table } from '@tiptap/extension-table/table'

import { SIGNATURE_MARK } from './signature.ts'

/** The styles of a table kept: its lines, spacing, sizes and alignment. Colours go, as in the rest of the text. */
const KEPT_STYLE =
  /^(?:border(?:-(?:collapse|spacing|radius|width|style|color|top|right|bottom|left))?|(?:padding|margin)(?:-(?:top|right|bottom|left))?|text-align|vertical-align|white-space|table-layout|(?:min-|max-)?(?:width|height))$/
/** Nothing a value could reach out or hide anything with: no quote, colon, slash or escape. */
const PLAIN_VALUE = /^[\w\s#%.,()+-]*$/
/** A cell across more is made up: the editor maps every column it claims. */
const MAX_SPAN = 100

function keptStyle(element: Element): string | null {
  const kept = (element.getAttribute('style') ?? '').split(';').flatMap((declaration) => {
    const colon = declaration.indexOf(':')
    const name = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    return colon > 0 && KEPT_STYLE.test(name) && value !== '' && PLAIN_VALUE.test(value) ? [`${name}: ${value}`] : []
  })
  return kept.length > 0 ? kept.join('; ') : null
}

function keptValue(element: Element, name: string): string | null {
  const value = element.getAttribute(name)
  return value !== null && PLAIN_VALUE.test(value) ? value : null
}

/** The attributes `names`, and `style`, as the HTML has them. */
function kept(...names: string[]): Record<string, Attribute> {
  return {
    ...Object.fromEntries(names.map((name) => [name, { default: null, parseHTML: (element: HTMLElement) => keptValue(element, name) }])),
    style: { default: null, parseHTML: keptStyle },
  }
}

function span(name: 'colspan' | 'rowspan'): Attribute {
  return {
    default: 1,
    parseHTML: (element) => Math.min(Math.max(Number.parseInt(element.getAttribute(name) ?? '', 10) || 1, 1), MAX_SPAN),
  }
}

function alignmentOf(element: Element): string | null {
  return /(?:^|;)\s*text-align\s*:\s*(\w+)/i.exec(element.getAttribute('style') ?? '')?.[1] ?? keptValue(element, 'align')
}

/** A cell's own alignment, or the one all its paragraphs share, where word processors put it. */
function cellAlign(cell: Element): string | null {
  if (alignmentOf(cell) !== null) {
    return keptValue(cell, 'align')
  }
  const [first, ...others] = Array.from(cell.children, (child) => (/^(?:P|DIV)$/.test(child.tagName) ? alignmentOf(child) : null))
  return first !== undefined && others.every((other) => other === first) ? first : null
}

function cellAttributes(): Record<string, Attribute> {
  return {
    ...kept('valign', 'width', 'height', 'nowrap', 'scope'),
    colspan: span('colspan'),
    rowspan: span('rowspan'),
    align: { default: null, parseHTML: cellAlign },
    // The library's own, which the table's columns stand for here.
    colwidth: { default: null, rendered: false, parseHTML: () => null },
  }
}

type Column = Record<string, string | null>

function columnsOf(table: Element): Column[] {
  return Array.from(table.querySelectorAll(':scope > colgroup > col, :scope > col'), (column) => ({
    span: keptValue(column, 'span'),
    width: keptValue(column, 'width'),
    style: keptStyle(column),
  }))
}

function tableSpec(node: DocNode, attributes: Record<string, unknown>): DOMOutputSpec {
  const columns = node.attrs['columns'] as Column[]
  const caption = node.attrs['caption'] as string | null
  return [
    'table',
    attributes,
    ...(caption === null ? [] : [['caption', {}, caption]]),
    ...(columns.length === 0 ? [] : [['colgroup', {}, ...columns.map((column) => ['col', column])]]),
    ['tbody', 0],
  ]
}

/** Whether the innermost table around the selection, or the one selected, has rows of different lengths, as layout tables do. */
function inUnevenTable({ selection }: EditorState): boolean {
  if (selection instanceof NodeSelection && selection.node.type.name === 'table') {
    return TableMap.get(selection.node).problems !== null
  }
  const { $from } = selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'table') {
      return TableMap.get($from.node(depth)).problems !== null
    }
  }
  return false
}

/**
 * The library's editing of cells, but for its repair of uneven tables: the cells it adds can move
 * the others along. Its selection and paste of several cells count on that repair, and could empty
 * a whole row without it, so an uneven table has neither.
 */
function cellEditing(): Plugin {
  const spec: PluginSpec<unknown> = tableEditing().spec
  return new Plugin({
    ...spec,
    props: {
      ...spec.props,
      handlePaste(view, event, slice) {
        return !inUnevenTable(view.state) && spec.props?.handlePaste?.call(this, view, event, slice) === true
      },
    },
    appendTransaction(transactions, _before, state) {
      if (inUnevenTable(state)) {
        const { selection } = state
        return selection instanceof CellSelection ? state.tr.setSelection(TextSelection.near(selection.$headCell, 1)) : null
      }
      // Told that nothing changed, it repairs nothing and only sets the selection right.
      return spec.appendTransaction?.call(this, transactions, state, state)
    },
  })
}

/**
 * The tables of a message, their cells' text edited as any other: what one is made of (merged
 * cells, borders, alignment, sizes, caption) stays as it was, with nothing here to change it.
 */
export const tableNodes: Extensions = [
  Table.extend({
    addAttributes: () => ({
      ...kept('align', 'border', 'cellpadding', 'cellspacing', 'width', 'height', 'dir'),
      columns: { default: [], rendered: false, parseHTML: columnsOf },
      caption: {
        default: null,
        rendered: false,
        parseHTML: (element) => element.querySelector(':scope > caption')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
      },
    }),
    parseHTML: () => [{ tag: 'table' }, { tag: 'caption', ignore: true }],
    renderHTML: ({ node, HTMLAttributes }) => tableSpec(node, HTMLAttributes),
    // One wider than the composer scrolls on its own.
    addNodeView: () => ({ node, HTMLAttributes }) => {
      const { dom: table, contentDOM } = DOMSerializer.renderSpec(document, tableSpec(node, HTMLAttributes))
      const dom = document.createElement('div')
      dom.className = 'overflow-x-auto'
      dom.append(table)
      return { dom, contentDOM: contentDOM ?? null }
    },
    addProseMirrorPlugins: () => [cellEditing()],
    addKeyboardShortcuts() {
      // The library's adds a row after the last cell, without the borders of the others.
      return { ...this.parent?.(), Tab: () => this.editor.commands.goToNextCell() }
    },
  }),
  TableRow.extend({ addAttributes: () => kept('align', 'valign', 'height') }),
  TableHeader.extend({ addAttributes: cellAttributes }),
  TableCell.extend({ addAttributes: cellAttributes }),
]

/**
 * The editor's HTML without the paragraph it puts around the text of every cell, whose margins
 * would make the rows taller in a mail client. A signature's own tables stay as they are.
 */
export function withPlainCells(html: string): string {
  if (!html.includes('<table')) {
    return html
  }
  const { body } = new window.DOMParser().parseFromString(html, 'text/html')
  for (const cell of body.querySelectorAll('td, th')) {
    const [only, ...others] = cell.children
    if (only?.tagName === 'P' && others.length === 0 && cell.closest(`[${SIGNATURE_MARK}]`) === null) {
      only.replaceWith(...only.childNodes)
    }
  }
  return body.innerHTML
}
