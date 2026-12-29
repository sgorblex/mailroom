import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'

import { tableNodes, withPlainCells } from './table-nodes.ts'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
})

function open(html: string): Editor {
  editor = new Editor({ extensions: [StarterKit.configure({ trailingNode: false }), ...tableNodes], content: html })
  return editor
}

/** Where the text `words` ends. */
function endOf({ state }: Editor, words: string): number {
  let end = 0
  state.doc.descendants((node, position) => {
    if (node.text === words) {
      end = position + node.nodeSize
    }
  })
  return end
}

/** `html` opened and written out again. */
const reopened = (html: string): string => withPlainCells(open(html).getHTML())

/** Styles as a browser writes them out. */
const PRICES =
  '<table align="center" border="1" cellpadding="4" width="600" style="border-collapse: collapse;"><caption>Prices</caption>' +
  '<colgroup><col width="40%"><col></colgroup><tbody>' +
  '<tr><th scope="col">Domain</th><th>Extensions</th><th style="text-align: right;">Yearly cost</th></tr>' +
  '<tr valign="top"><td style="padding: 4px 8px; border: 1px solid rgb(51, 51, 51);" rowspan="2">example.org</td><td>.net</td><td align="right">10</td></tr>' +
  '<tr><td>.eu</td><td align="right">12</td></tr>' +
  '<tr><td colspan="3"><p>Paid</p><p>yearly</p></td></tr></tbody></table>'

describe('tables', () => {
  it('stay as they were: merged cells, borders, alignment, sizes', () => {
    const html = `<p>Hi</p>${PRICES}<p>and</p>${PRICES}<blockquote>${PRICES}</blockquote>`
    expect(reopened(html)).toBe(html)
  })

  it('stay so when a cell is edited, with nothing added to the others', () => {
    const at = open(PRICES)
    at.commands.insertContentAt(endOf(at, '.net'), ' and .com')
    expect(withPlainCells(at.getHTML())).toBe(PRICES.replace('.net', '.net and .com'))
  })

  describe('with rows of different lengths', () => {
    const UNEVEN =
      '<table><tbody><tr><td colspan="3">Wide</td></tr><tr><td>one</td></tr><tr><td>two</td><td rowspan="4">three</td></tr></tbody></table>'

    it('get no cells of their own when one is edited', () => {
      const at = open(UNEVEN)
      at.commands.insertContentAt(endOf(at, 'one'), '!')
      expect(withPlainCells(at.getHTML())).toBe(UNEVEN.replace('one', 'one!'))
    })

    it('lose no row to a selection of cells', () => {
      const at = open(UNEVEN)
      const cell = (words: string) => at.state.doc.resolve(endOf(at, words)).before(-1)
      at.commands.setCellSelection({ anchorCell: cell('one'), headCell: cell('three') })
      at.commands.deleteSelection()
      expect(withPlainCells(at.getHTML())).toBe(UNEVEN)
    })
  })

  it('empty the cells selected together, and no other', () => {
    const at = open(PRICES)
    const cell = (words: string) => at.state.doc.resolve(endOf(at, words)).before(-1)
    at.commands.setCellSelection({ anchorCell: cell('.net'), headCell: cell('12') })
    at.commands.deleteSelection()
    expect(withPlainCells(at.getHTML())).toBe(PRICES.replace(/>(?:\.net|\.eu|10|12)</g, '><'))
  })

  it('keep the rows of a head and a foot', () => {
    expect(reopened('<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td></tr></tbody><tfoot><tr><td>C</td></tr></tfoot></table>')).toBe(
      '<table><tbody><tr><th>A</th></tr><tr><td>B</td></tr><tr><td>C</td></tr></tbody></table>',
    )
  })

  it('take the alignment a word processor gives the paragraphs of a cell', () => {
    expect(reopened('<table><tbody><tr><td><p style="text-align:right">10</p></td><td><p align="right">1</p><p>2</p></td></tr></tbody></table>')).toBe(
      '<table><tbody><tr><td align="right">10</td><td><p>1</p><p>2</p></td></tr></tbody></table>',
    )
  })

  it('keep no style that could cover the page or load anything, and no span without end', () => {
    const cell = '<td colspan="100000" rowspan="0" onclick="x()" style="position:fixed;background:url(https://example.org/a);width:10px;border-color:url(//example.org)">A</td>'
    expect(reopened(`<table><tbody><tr>${cell}</tr></tbody></table>`)).toBe('<table><tbody><tr><td style="width: 10px;" colspan="100">A</td></tr></tbody></table>')
  })

  it('leave the tables of a signature alone', () => {
    const html = '<table><tbody><tr><td>A</td></tr></tbody></table><div data-mailroom-signature=""><table><tbody><tr><td><p>B</p></td></tr></tbody></table></div>'
    expect(withPlainCells(html)).toBe(html)
  })
})
