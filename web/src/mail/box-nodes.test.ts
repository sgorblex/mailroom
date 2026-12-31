import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { bodyNodes } from './body-nodes.ts'
import { isBodyEditable } from './editable.ts'
import { withOwnLooks } from './look-marks.ts'
import { savedHtml } from './saved-html.ts'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

/** `html` opened and saved, which a second round leaves alone. */
function reopened(html: string): string {
  const once = [html, html].reduce((from) => {
    editor?.destroy()
    editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: withOwnLooks(from) })
    return savedHtml(editor)
  }, html)
  editor?.destroy()
  editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: once })
  expect(savedHtml(editor)).toBe(once)
  return once
}

const line = (text: string): string => `<p style="margin: 0px;">${text}</p>`

// As the server gives them: sanitised, without classes.
describe("another client's draft", () => {
  it('from Gmail keeps its lines, its colours and its quote', () => {
    const html =
      '<div dir="ltr">Hello <b>there</b><div><br></div><div style="text-align:center"><font color="#ff0000">Red</font></div>' +
      '<div><ul><li style="margin-left:15px">One</li></ul></div></div><br><div><div dir="ltr">On Monday Ada wrote:<br></div>' +
      '<blockquote style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Hi<br></div></blockquote></div>'
    expect(isBodyEditable(html)).toBe(true)
    const saved = reopened(html)
    expect(saved).toContain(`${line('Hello <strong>there</strong>')}${line('<br>')}<p style="margin: 0px; text-align: center;"><span style="color: rgb(255, 0, 0);">Red</span></p>`)
    expect(saved).toContain('<ul><li style="margin-left: 15px;">One</li></ul>')
    expect(saved).toContain(line('On Monday Ada wrote:'))
    const quote = new DOMParser().parseFromString(saved, 'text/html').querySelector('blockquote')
    expect(quote?.style.borderLeftWidth).toBe('1px')
    expect(quote?.innerHTML).toBe(line('Hi'))
  })

  it('from Thunderbird keeps its fonts and a plain message it quotes', () => {
    const html =
      '<p><font face="Georgia">Hello</font> <code>x = 1</code></p><div>On 1/2/26 Ada wrote:<br></div>' +
      '<blockquote type="cite"><pre>One\n  two\n</pre></blockquote><p>H<sub>2</sub>O</p>'
    expect(isBodyEditable(html)).toBe(true)
    const saved = reopened(html)
    expect(saved).toContain('<p><span style="font-family: Georgia;">Hello</span> <span style="font-family: monospace;">x = 1</span></p>')
    expect(saved).toContain('<pre>One\n  two\n</pre>')
    expect(saved).toContain('<p>H<sub>2</sub>O</p>')
  })

  it('keeps the boxes that show, around its blocks, and no others', () => {
    const html = '<div><div style="padding: 8px; background-color: rgb(238, 238, 238);"><p>One</p><p>Two</p></div></div>'
    expect(isBodyEditable(html)).toBe(true)
    expect(reopened(html)).toBe('<div style="padding: 8px; background-color: rgb(238, 238, 238);"><p>One</p><p>Two</p></div>')
    expect(reopened('<center><p>One</p></center>')).toBe('<div style="text-align: center;"><p>One</p></div>')
  })

  it('keeps a table where what is around puts it', () => {
    const cells = '<tbody><tr><td>One</td></tr></tbody></table>'
    expect(reopened(`<center><table>${cells}</center>`)).toBe(`<div style="text-align: center;"><table align="center">${cells}</div>`)
    expect(reopened(`<div align="right"><table>${cells}</div>`)).toContain('<table style="margin-left: auto;">')
  })

  it('keeps the direction of a part written the other way', () => {
    expect(reopened('<div dir="rtl"><p>One</p><div dir="ltr">Two</div></div>')).toBe(`<div dir="rtl"><p>One</p><p style="margin: 0px;" dir="ltr">Two</p></div>`)
  })

  it('keeps a preformatted text whole: a first line that is blank, and how its lines wrap', () => {
    const html = '<pre style="white-space: pre-wrap;">\n\nOne</pre><p><span style="color: red;">Two</span></p>'
    expect(isBodyEditable(html)).toBe(true)
    expect(reopened(html)).toBe(html)
  })

  it('is not said to lose what changes nothing', () => {
    expect(isBodyEditable('<p>One <span style="text-align: center; font-weight: bold !important; white-space: pre-wrap; display: inline;">two</span></p>')).toBe(true)
  })

  it('is said to lose what the editor has no place for', () => {
    for (const html of ['<p><span style="display: none">One</span></p>', '<p style="white-space: pre-wrap">a  b</p>', '<dl><dt>One</dt><dd>Two</dd></dl>', '<p><span style="letter-spacing: 3px">One</span></p>', '<details><summary>One</summary>Two</details>']) {
      expect(isBodyEditable(html)).toBe(false)
    }
    // The signature is kept as it is, whatever it holds.
    expect(isBodyEditable('<p>One</p><div data-mailroom-signature=""><dl><dt>Me</dt></dl></div>')).toBe(true)
  })
})

it('spaces that a page would leave out are kept', () => {
  editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: '' })
  editor.commands.insertContent([{ type: 'text', text: ' a  b ' }, { type: 'text', text: ' c', marks: [{ type: 'bold' }] }])
  const saved = savedHtml(editor)
  expect(saved).toBe(line('&nbsp;a &nbsp;b <strong>&nbsp;c</strong>'))
  expect(reopened(saved)).toBe(saved)
})
