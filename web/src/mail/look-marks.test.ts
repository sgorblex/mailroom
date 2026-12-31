import { Editor } from '@tiptap/react'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it } from 'vitest'

import { bodyNodes } from './body-nodes.ts'
import { clearFormatting } from './clear-formatting.ts'
import { withoutPageLook, withOwnLooks } from './look-marks.ts'
import { savedHtml } from './saved-html.ts'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function open(html: string): Editor {
  editor?.destroy()
  editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: withOwnLooks(html) })
  return editor
}

/** `html` opened and saved, which a second round leaves alone. */
function reopened(html: string): string {
  const once = savedHtml(open(html))
  expect(savedHtml(open(once))).toBe(once)
  return once
}

const red = (text: string): string => `<span style="color: rgb(204, 0, 0);">${text}</span>`

describe('the colours, sizes and fonts of a message', () => {
  it('stay as they were', () => {
    const html =
      `<h2 style="text-align: center;">${red('Fair')}</h2>` +
      '<p><span style="font-size: 18px;"><span style="font-family: Georgia, serif;">Big</span></span> and ' +
      '<span style="background-color: rgb(255, 255, 0);">marked</span></p>' +
      `<table><tbody><tr bgcolor="#eeeeee"><td style="background-color: rgb(1, 2, 3);">${red('12')}</td></tr></tbody></table>` +
      `<ul><li style="color: rgb(204, 0, 0);">${red('Dot')}</li></ul>` +
      '<p><a href="https://x.example" style="padding: 8px; background-color: rgb(1, 2, 3); text-decoration: none;"><span style="color: rgb(255, 255, 255);">Go</span></a></p>'
    expect(reopened(html).replaceAll(/ (?:target|rel)="[^"]*"/g, '')).toBe(html)
  })

  it('come from what the text is in, and from old markup', () => {
    expect(reopened('<div style="color:#c00">One<p>Two <span style="color:blue">three</span></p></div>')).toBe(
      `<p style="margin: 0px;">${red('One')}</p><p>${red('Two ')}<span style="color: blue;">three</span></p>`,
    )
    expect(reopened('<p align="right"><font color="#cc0000" size="5">Old</font></p>')).toBe(
      `<p style="text-align: right;"><span style="font-size: x-large;">${red('Old')}</span></p>`,
    )
  })

  it('leave a link in them its own', () => {
    expect(reopened('<p style="color:#c00">See <a href="https://x.example">this</a></p>')).toMatch(/<\/span><a [^>]*>this<\/a><\/p>$/)
    expect(reopened('<p style="color:#c00">See <a style="color:#c00" href="https://x.example">this</a></p>')).toContain(`>${red('this')}</a>`)
  })

  it('are those around where a text says so, a link too', () => {
    expect(reopened(`<p style="color:#c00">One <span style="color:inherit">two</span></p>`)).toBe(`<p>${red('One two')}</p>`)
    expect(reopened('<p>See <a style="color:inherit" href="https://x.example">this</a></p>')).toMatch(/style="color: inherit;">this<\/a>/)
  })

  it('give a heading the size it had, of the text around it', () => {
    expect(reopened('<h1 style="font-size:150%">One</h1>')).toBe('<h1><span style="font-size: 0.75em;">One</span></h1>')
  })

  it('leave a signature kept as it is alone', () => {
    const kept = '<div style="color:#c00"><div data-mailroom-signature=""><dl><dt><a href="https://x.example">Me</a></dt></dl></div></div>'
    expect(withOwnLooks(kept)).not.toContain('linktext')
  })

  it('take nothing that reaches out or covers the page', () => {
    expect(reopened('<p style="background-color:var(--card);position:fixed;color:var(--card)">One</p>')).toBe('<p>One</p>')
  })

  it('keep the line a break opens at the end of a coloured one', () => {
    expect(reopened('<p style="margin:0;color:#c00">One<br><br></p>')).toBe(`<p style="margin: 0px;">${red('One<br>')}<br></p>`)
  })
})

describe('a paste', () => {
  it('leaves the look of the page it is from, but for what stands out and the cells of tables', () => {
    const pasted =
      '<p style="color: rgb(36, 41, 47); font-family: Arial; font-size: 16px; background-color: rgb(255, 255, 255)">Text ' +
      '<span style="color: rgb(200, 0, 0); font-size: 16px">red</span> <a href="https://x.example" style="color: rgb(0, 0, 238)">link</a></p>' +
      '<table><tbody><tr><td style="background-color: rgb(200, 230, 255); font-size: 16px">Cell</td></tr></tbody></table>'
    expect(withoutPageLook(pasted)).toBe(
      '<p>Text <span style="color: rgb(200, 0, 0);">red</span> <a href="https://x.example">link</a></p>' +
        '<table><tbody><tr><td style="background-color: rgb(200, 230, 255);">Cell</td></tr></tbody></table>',
    )
  })

  it('keeps the text of a coloured badge legible, and greys however written are not colours', () => {
    const badge = '<span style="background-color: rgb(200, 0, 0); color: rgb(255, 255, 255);">New</span>'
    expect(withoutPageLook(badge)).toBe(badge)
    expect(withoutPageLook('<p style="color: oklch(0.2 0.01 250)"><font color="#333333">One</font></p>')).toBe('<p><font>One</font></p>')
  })

  it('from the editor keeps all of it', () => {
    const own = '<p data-pm-slice="1 1 []" style="font-size: 16px; color: black">One</p>'
    expect(withoutPageLook(own)).toBe(own)
  })
})

describe('clearing the formatting', () => {
  it('leaves the text selected as typed anew, its links and its space', () => {
    const at = open(`<h2 style="margin: 4px; text-align: center;"><strong>${red('One')}</strong> <a href="https://x.example">two</a></h2><p><em>Three</em></p>`)
    at.commands.setTextSelection({ from: 1, to: 8 })
    clearFormatting(at)
    expect(savedHtml(at)).toMatch(/^<p style="margin: 4px;">One <a [^>]*>two<\/a><\/p><p><em>Three<\/em><\/p>$/)
  })

  it('with nothing selected clears the line at the cursor', () => {
    const at = open('<p><em>One</em></p><p><em>Two</em></p>')
    at.commands.setTextSelection(2)
    clearFormatting(at)
    expect(savedHtml(at)).toBe('<p>One</p><p><em>Two</em></p>')
  })

  it('takes the colours but not the shape of a table and its list', () => {
    const at = open(`<table><tbody><tr><td><ul><li>${red('One')}</li></ul></td></tr></tbody></table>`)
    at.commands.selectAll()
    clearFormatting(at)
    expect(savedHtml(at)).toBe('<table><tbody><tr><td><ul><li>One</li></ul></td></tr></tbody></table>')
  })

  it('clears each of the cells selected', () => {
    const cell = (text: string): string => `<td><p style="margin: 0px;">${text}</p></td>`
    const at = open(`<table><tbody><tr>${cell(red('A'))}${cell(red('B'))}</tr><tr>${cell(red('C'))}${cell(red('D'))}</tr></tbody></table>`)
    const cells: number[] = []
    at.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cells.push(pos)
    })
    at.view.dispatch(at.state.tr.setSelection(CellSelection.create(at.state.doc, cells[0] ?? 0, cells[2])))
    clearFormatting(at)
    expect(savedHtml(at).match(/>\w<\/(?:td|span)>/g)).toEqual(['>A</td>', '>B</span>', '>C</td>', '>D</span>'])
  })

  it.each(['style="text-align: center;"', 'align="center"'])('leaves the lines beside it in a cell with %s where they are', (centred) => {
    const at = open(`<blockquote style="text-align: right;"><table><tbody><tr><td ${centred}><p>One</p><p>Two</p></td></tr></tbody></table></blockquote>`)
    at.state.doc.descendants((node, pos) => {
      if (node.text === 'One') at.commands.setTextSelection(pos)
    })
    clearFormatting(at)
    expect(savedHtml(at)).toContain(`<td ${centred}><p>One</p><p>Two</p></td>`)
  })

  it('takes the look of the list around the line, whose other items keep it', () => {
    const at = open('<ul style="color:#c00;font-size:20px"><li>One</li><li>Two</li></ul>')
    at.commands.setTextSelection(4)
    clearFormatting(at)
    expect(savedHtml(at)).toMatch(/^<ul><li>One<\/li><li style="color: rgb\(204, 0, 0\); font-size: 20px;"><span/)
  })
})
