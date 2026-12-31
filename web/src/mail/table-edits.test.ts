import { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import { bodyNodes } from './body-nodes.ts'
import { savedHtml } from './saved-html.ts'
import { addColumn, addRow, deleteColumn, deleteRow, deleteTable, insertTable, nextCell, tableHere, toggleHeaderRow } from './table-edits.ts'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

/** The editor open on `html`, the cursor in the text `at`. */
function open(html: string, at?: string): Editor {
  editor?.destroy()
  editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: html })
  const { doc } = editor.state
  let found = 1
  doc.descendants((node, pos) => {
    if (at !== undefined && node.isText && node.text?.includes(at) === true) {
      found = pos + node.text.indexOf(at)
    }
  })
  editor.commands.setTextSelection(found)
  return editor
}

/** The words of each row's cells, `#` before a header's. */
function rows(at: Editor): string[] {
  const page = new DOMParser().parseFromString(savedHtml(at), 'text/html')
  return Array.from(page.querySelectorAll('tr'), (row) =>
    Array.from(row.children, (cell) => `${cell.tagName === 'TH' ? '#' : ''}${cell.textContent}`).join('|'),
  )
}

const table = (...lines: string[]): string =>
  `<table><tbody>${lines.map((line) => `<tr>${line.split('|').map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`

describe('a new table', () => {
  it('takes the place of a blank line, ruled, with a line below it', () => {
    const at = open('')
    insertTable(at)
    at.commands.insertContent('First')
    expect(rows(at)).toEqual(['First||', '||', '||'])
    const html = savedHtml(at)
    const first = new DOMParser().parseFromString(html, 'text/html').querySelector('td')
    expect(first?.style.borderTopWidth).toBe('1px')
    expect(first?.style.padding).toBe('4px 8px')
    expect(html).toMatch(/^<table style="border-collapse: collapse; width: 100%;"><tbody><tr><td style="[^"]*">First<\/td>/)
    expect(html).toMatch(/<\/table><p style="margin: 0px;"><br><\/p>$/)
    expect(savedHtml(open(html))).toBe(html)
  })

  it('goes below the line at the cursor, and above what follows', () => {
    const at = open('<p>One</p><p>Two</p>', 'One')
    insertTable(at)
    expect(savedHtml(at)).toMatch(/^<p>One<\/p><table.*<\/table><p>Two<\/p>$/)
  })
})

describe('rows and columns', () => {
  it('are added beside the cursor, looking as those next to them but for their size', () => {
    const cell = (text: string, height = ''): string => `<td style="border: 1px solid;${height}" valign="top">${text}</td>`
    const at = open(`<table><tbody><tr>${cell('A', ' height: 40px;')}${cell('B')}</tr></tbody></table>`, 'A')
    addRow(at, 'below')
    addRow(at, 'above')
    addColumn(at, 'left')
    addColumn(at, 'right')
    expect(rows(at)).toEqual(['|||', '|A||B', '|||'])
    const cells = new DOMParser().parseFromString(savedHtml(at), 'text/html').querySelectorAll('td')
    expect(new Set(Array.from(cells, (each) => `${String(each.getAttribute('style'))} ${String(each.getAttribute('valign'))}`))).toEqual(
      new Set(['border: 1px solid; top', 'height: 40px; border: 1px solid; top']),
    )
  })

  it('are added aligned as the row beside them', () => {
    const at = open('<table><tbody><tr align="center" valign="top" height="40"><td>A</td></tr></tbody></table>', 'A')
    addRow(at, 'below')
    expect(savedHtml(at)).toMatch(/<\/tr><tr align="center" valign="top"><td>/)
  })

  it('go without the look of a header row beside them', () => {
    const at = open('<table><tbody><tr align="right"><th>A</th></tr><tr align="center"><td>B</td></tr></tbody></table>', 'A')
    addRow(at, 'below')
    expect(savedHtml(at)).toMatch(/<\/tr><tr align="center"><td>/)
  })

  it('go at the cursor, and the table with the last', () => {
    const at = open(table('A|B', 'C|D'), 'D')
    deleteRow(at)
    expect(rows(at)).toEqual(['A|B'])
    deleteColumn(at)
    expect(rows(at)).toHaveLength(1)
    deleteColumn(at)
    expect(savedHtml(at)).toBe('<p style="margin: 0px;"><br></p>')
  })

  it('keep the widths the columns have', () => {
    const at = open(`<table><colgroup><col span="2" width="50"><col width="90"></colgroup><tbody><tr><td>A</td><td>B</td><td>C</td></tr></tbody></table>`, 'B')
    addColumn(at, 'right')
    expect(savedHtml(at)).toContain('<colgroup><col width="50"><col width="50"><col><col width="90"></colgroup>')
    deleteColumn(at)
    expect(savedHtml(at)).toContain('<colgroup><col width="50"><col><col width="90"></colgroup>')
  })

  it('grow a merged cell they cross', () => {
    const at = open('<table><tbody><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr></tbody></table>', 'B')
    addRow(at, 'below')
    expect(savedHtml(at)).toContain('<td rowspan="3">A</td>')
    expect(rows(at)).toEqual(['A|B', '', 'C'])
  })
})

it('a header row is turned on and off, its cells as they were', () => {
  const at = open(table('A|B', 'C|D'), 'A')
  toggleHeaderRow(at)
  expect(rows(at)).toEqual(['#A|#B', 'C|D'])
  expect(tableHere(at.state)?.headerRow).toBe(true)
  addRow(at, 'below')
  expect(rows(at)).toEqual(['#A|#B', '|', 'C|D'])
  toggleHeaderRow(at)
  expect(rows(at)[0]).toBe('A|B')
})

it('a header row is turned off where it is the only row, and leaves a header column', () => {
  const only = open('<table><tbody><tr><th>A</th><th>B</th></tr></tbody></table>', 'A')
  toggleHeaderRow(only)
  expect(rows(only)).toEqual(['A|B'])
  const both = open('<table><tbody><tr><th>A</th><th>B</th></tr><tr><th>C</th><td>D</td></tr></tbody></table>', 'A')
  toggleHeaderRow(both)
  expect(rows(both)).toEqual(['#A|B', '#C|D'])
})

it('a selection that leaves the table is in none', () => {
  const at = open(`${table('A|B')}<p>After</p>`, 'B')
  const { from } = at.state.selection
  at.commands.setTextSelection({ from, to: at.state.doc.content.size - 2 })
  expect(tableHere(at.state)).toBeNull()
  expect(nextCell(at)).toBe(false)
})

it('Tab goes to the next cell, and on to a new row after the last', () => {
  const at = open(table('A|B'), 'A')
  nextCell(at)
  at.commands.insertContent('b')
  expect(nextCell(at)).toBe(true)
  at.commands.insertContent('c')
  expect(rows(at)).toEqual(['A|b', 'c|'])
})

describe('a table whose rows differ in length', () => {
  it('is said to be one, and gets no row from Tab', () => {
    const at = open('<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></tbody></table>', 'C')
    expect(tableHere(at.state)?.uneven).toBe(true)
    expect(nextCell(at)).toBe(false)
    deleteTable(at)
    expect(savedHtml(at)).not.toContain('table')
  })
})

it('the table goes, and not only a line selected in it', () => {
  const at = open('<p>One</p><table><tbody><tr><td><hr></td></tr></tbody></table>')
  at.state.doc.descendants((node, pos) => {
    if (node.type.name === 'horizontalRule') at.view.dispatch(at.state.tr.setSelection(NodeSelection.create(at.state.doc, pos)))
  })
  deleteTable(at)
  expect(savedHtml(at)).toBe('<p>One</p>')
})

it('a table selected whole is deleted', () => {
  const at = open(`<p>One</p>${table('A')}`)
  at.view.dispatch(at.state.tr.setSelection(NodeSelection.create(at.state.doc, 5)))
  deleteTable(at)
  expect(savedHtml(at)).toBe('<p>One</p>')
})
