import type { Editor } from '@tiptap/react'
import type { Attrs, Node as DocNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import { NodeSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import * as tables from '@tiptap/pm/tables'

import { insertBlock } from './insert-block.ts'
import { declarations } from './kept-style.ts'

/** A cell across more is made up: the editor maps every column it claims. */
export const MAX_SPAN = 100

/** What the HTML says of a column. */
export type Column = Record<string, string | null>

function innermostTable($pos: ResolvedPos): DocNode | null {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === 'table') {
      return $pos.node(depth)
    }
  }
  return null
}

function selectedTable({ selection }: EditorState): DocNode | null {
  return selection instanceof NodeSelection && selection.node.type.name === 'table' ? selection.node : null
}

/** The innermost table around each end of the selection, or the one selected. */
export function tablesAtEnds(state: EditorState): (DocNode | null)[] {
  const selected = selectedTable(state)
  return selected === null ? [innermostTable(state.selection.$anchor), innermostTable(state.selection.$head)] : [selected]
}

/** The table the whole selection is in, or the one selected. */
function tableAround(state: EditorState): DocNode | null {
  const [table = null, ...others] = tablesAtEnds(state)
  return others.every((other) => other === table) ? table : null
}

/** Whether `table` has rows of different lengths, as layout tables do. */
export function isUneven(table: DocNode): boolean {
  return tables.TableMap.get(table).problems !== null
}

/** The table around the cursor, for what can be done to it. */
export interface TableHere {
  /** Its rows differ in length, as in a mail's layout: a row or a column more would move its cells along. */
  uneven: boolean
  headerRow: boolean
}

/** A new table: ruled cells over the width there is, its lines and space said, since a mail client draws none. */
const TABLE_LOOK = 'border-collapse: collapse; width: 100%'
const CELL_LOOK = 'border: 1px solid #ccc; padding: 4px 8px; text-align: left'
const NEW_ROWS = 3
const NEW_COLUMNS = 3

export function tableHere(state: EditorState): TableHere | null {
  const table = tableAround(state)
  if (table === null) {
    return null
  }
  return { uneven: isUneven(table), headerRow: table.firstChild !== null && isHeaderRow(table.firstChild) }
}

function isHeaderRow(row: DocNode): boolean {
  return row.children.every((cell) => cell.type.name === 'tableHeader')
}

function newTable(schema: Schema): DocNode {
  const cell = (): DocNode => schema.node('tableCell', { style: CELL_LOOK }, schema.node('paragraph'))
  const row = (): DocNode => schema.node('tableRow', null, Array.from({ length: NEW_COLUMNS }, cell))
  return schema.node('table', { style: TABLE_LOOK }, Array.from({ length: NEW_ROWS }, row))
}

export function insertTable(editor: Editor): void {
  insertBlock(editor, newTable(editor.state.schema), 'in')
}

/** What a row or a cell added beside `like` has of it: its look, not its size. */
function lookForNew(like: DocNode): Attrs {
  const { style, align, valign, nowrap, bgcolor } = like.attrs as Record<string, unknown>
  const look = declarations(style as string | null).filter((each) => !/^(?:min-|max-)?(?:width|height):/.test(each))
  return { style: look.length > 0 ? look.join('; ') : null, align, valign, nowrap, bgcolor }
}

/** The row or the column `at`, just added, and its cells, given the look of those beside it: `beside` first, unless they are headers and it is not. */
function dress(tr: Transaction, tableStart: number, at: number, beside: number, by: 'row' | 'column'): void {
  const table = tr.doc.nodeAt(tableStart - 1)
  if (table === null) {
    return
  }
  const map = tables.TableMap.get(table)
  const { width, height } = map
  const length = by === 'row' ? height : width
  const cellAt = (line: number, across: number): { pos: number; node: DocNode } | null => {
    const pos = by === 'row' ? map.map[line * width + across] : map.map[across * width + line]
    const node = pos === undefined ? null : table.nodeAt(pos)
    return line < 0 || line >= length || pos === undefined || node === null ? null : { pos, node }
  }
  const others = [beside, 2 * at - beside]
  if (by === 'row') {
    const row = table.child(at)
    const like = others.map((line) => table.maybeChild(line)).find((other) => other !== null && isHeaderRow(other) === isHeaderRow(row))
    let pos = tableStart
    for (let above = 0; above < at; above += 1) {
      pos += table.child(above).nodeSize
    }
    tr.setNodeMarkup(pos, null, like ? lookForNew(like) : null)
  }
  for (let across = 0; across < (by === 'row' ? width : height); across += 1) {
    const cell = cellAt(at, across)
    const neighbours = others.flatMap((line) => cellAt(line, across) ?? []).filter(({ pos }) => pos !== cell?.pos)
    const like = neighbours.find(({ node }) => node.type === cell?.node.type) ?? neighbours[0]
    // One that a merged cell covers is that cell, not a new one.
    const rect = cell === null ? null : map.findCell(cell.pos)
    if (cell !== null && like !== undefined && rect !== null && (by === 'row' ? rect.bottom - rect.top : rect.right - rect.left) === 1) {
      tr.setNodeMarkup(tableStart + cell.pos, null, { ...cell.node.attrs, ...lookForNew(like.node) })
    }
  }
}

/** The table's columns, one for each it has, with `change` made to them; none stay none. */
function changeColumns(tr: Transaction, tableStart: number, change: (columns: Column[]) => void): void {
  const table = tr.doc.nodeAt(tableStart - 1)
  const columns = ((table?.attrs['columns'] as Column[] | undefined) ?? []).flatMap((column) =>
    Array.from({ length: Math.min(Math.max(Number(column['span']) || 1, 1), MAX_SPAN) }, () => ({ ...column, span: null })),
  )
  if (table !== null && columns.length > 0) {
    change(columns)
    tr.setNodeMarkup(tableStart - 1, null, { ...table.attrs, columns })
  }
}

export function addRow({ state, view }: Editor, where: 'above' | 'below'): void {
  const rect = tables.selectedRect(state)
  const at = where === 'above' ? rect.top : rect.bottom
  const tr = tables.addRow(state.tr, rect, at)
  dress(tr, rect.tableStart, at, where === 'above' ? at + 1 : at - 1, 'row')
  view.dispatch(tr.scrollIntoView())
}

export function addColumn({ state, view }: Editor, where: 'left' | 'right'): void {
  const rect = tables.selectedRect(state)
  const at = where === 'left' ? rect.left : rect.right
  const tr = tables.addColumn(state.tr, rect, at)
  dress(tr, rect.tableStart, at, where === 'left' ? at + 1 : at - 1, 'column')
  changeColumns(tr, rect.tableStart, (columns) => {
    columns.splice(at, 0, { span: null, width: null, style: null })
  })
  view.dispatch(tr)
}

/** The row at the cursor, or those selected; the table with its last. */
export function deleteRow({ state, view }: Editor): void {
  const { top, bottom, map } = tables.selectedRect(state)
  const remove = top === 0 && bottom === map.height ? tables.deleteTable : tables.deleteRow
  remove(state, view.dispatch)
}

/** The column at the cursor, or those selected; the table with its last. */
export function deleteColumn({ state, view }: Editor): void {
  const { left, right, map, tableStart } = tables.selectedRect(state)
  if (left === 0 && right === map.width) {
    tables.deleteTable(state, view.dispatch)
    return
  }
  tables.deleteColumn(state, (tr) => {
    changeColumns(tr, tableStart, (columns) => {
      columns.splice(left, right - left)
    })
    view.dispatch(tr)
  })
}

export function deleteTable({ state, view }: Editor): void {
  if (selectedTable(state) !== null) {
    view.dispatch(state.tr.deleteSelection())
  } else {
    tables.deleteTable(state, view.dispatch)
  }
}

/** Makes the first row's cells headers, or cells again: but for the first, where the rows below start with a header too. */
export function toggleHeaderRow({ state, view }: Editor): void {
  const { map, table, tableStart } = tables.selectedRect(state)
  const on = tableHere(state)?.headerRow !== true
  const first = map.map[0]
  const below = map.map.filter((pos, index) => index % map.width === 0 && pos !== first)
  const headerColumn = below.length > 0 && below.every((pos) => table.nodeAt(pos)?.type.name === 'tableHeader')
  const tr = state.tr
  for (const pos of new Set(map.map.slice(0, map.width))) {
    const stays = headerColumn && pos === first
    tr.setNodeMarkup(tableStart + pos, state.schema.nodes[on || stays ? 'tableHeader' : 'tableCell'], table.nodeAt(pos)?.attrs)
  }
  view.dispatch(tr)
}

/** Tab in a table: the next cell, a new row after the last. */
export function nextCell(editor: Editor): boolean {
  if (tables.goToNextCell(1)(editor.state, editor.view.dispatch)) {
    return true
  }
  const here = tableHere(editor.state)
  if (here === null || here.uneven) {
    return false
  }
  addRow(editor, 'below')
  return tables.goToNextCell(1)(editor.state, editor.view.dispatch)
}
