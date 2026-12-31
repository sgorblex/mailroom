import { readFileSync } from 'node:fs'
import path from 'node:path'

import { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { bodyNodes } from './body-nodes.ts'
import { savedHtml } from './saved-html.ts'
import { linesOf } from './spacing.ts'

const RICH_BODY = readFileSync(path.resolve(import.meta.dirname, 'rich-body.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '')

/** What a mail client's browser gives a message that says nothing (HTML's own rendering rules): jsdom has them only as logical margins, which it never resolves. */
const DEFAULTS = `
  .message :is(p, ul, ol, blockquote) { margin-top: 1em; margin-bottom: 1em }
  .message :is(ul, ol) :is(ul, ol) { margin-top: 0; margin-bottom: 0 }
  .message :is(h1, h2, h3, h4, h5, h6) { font-weight: bold }
  .message h1 { margin-top: 0.67em; margin-bottom: 0.67em; font-size: 2em }
  .message h2 { margin-top: 0.83em; margin-bottom: 0.83em; font-size: 1.5em }
  .message h3 { margin-top: 1em; margin-bottom: 1em; font-size: 1.17em }
  .message h4 { margin-top: 1.33em; margin-bottom: 1.33em }
  .message h5 { margin-top: 1.67em; margin-bottom: 1.67em; font-size: 0.83em }
  .message h6 { margin-top: 2.33em; margin-bottom: 2.33em; font-size: 0.67em }`

let editor: Editor | undefined
let styles: HTMLStyleElement

// The composer's page: preflight takes the margins away, and `rich-body.css` gives them back.
beforeEach(() => {
  styles = document.createElement('style')
  styles.textContent = `.rich-body, .rich-body * { margin: 0; padding: 0; font-size: inherit; font-weight: inherit } ${RICH_BODY} ${DEFAULTS}`
  document.head.append(styles)
})

afterEach(() => {
  editor?.destroy()
  editor = undefined
  styles.remove()
  document.body.replaceChildren()
})

function open(html: string): Editor {
  editor?.destroy()
  const element = document.createElement('div')
  document.body.replaceChildren(element)
  editor = new Editor({
    element,
    extensions: bodyNodes,
    content: html,
    editorProps: { attributes: { class: 'rich-body' } },
  })
  return editor
}

const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote'

/** The lines a block shows: a break that ends it shows none, in the editor its own does not count. */
function linesIn(block: Element): number {
  const breaks = Array.from(block.querySelectorAll('br'))
  return block.textContent === '' && breaks.length === 0 ? 0 : Math.max(breaks.filter((br) => br.nextSibling !== null).length + 1, 1)
}

/** The tight wrapper the editor puts around the text of an item or a cell, which a message goes without. */
function isWrapper(block: Element): boolean {
  return block.tagName === 'P' && /^(?:LI|TD|TH)$/.test(block.parentElement?.tagName ?? '') && getComputedStyle(block).marginTop === '0px'
}

const TEXT = /^(?:P|H[1-6])$/

/** Each block of `root` with its size and the space around it, as the page's styles or the browser's own give it. */
function gaps(root: Element): string[] {
  return Array.from(root.querySelectorAll(BLOCKS))
    .filter((block) => !isWrapper(block))
    .map((block) => {
      const { marginTop, marginBottom, fontSize, fontWeight } = getComputedStyle(block)
      return `${block.tagName} ${block.textContent}: ${marginTop} ${marginBottom} ${fontSize} ${fontWeight}${TEXT.test(block.tagName) ? ` ${String(linesIn(block))}` : ''}`
    })
}

/** The blocks of the message `html`, with nothing but the browser's own styles. */
function arrived(html: string): string[] {
  const message = document.createElement('div')
  message.className = 'message'
  message.innerHTML = html
  document.body.append(message)
  const seen = gaps(message)
  message.remove()
  return seen
}

/** What `at` saves, once checked to look in a mail client as it does here, and to stay so opened again. */
function saved(at: Editor): string {
  const html = savedHtml(at)
  expect(arrived(html)).toEqual(gaps(at.view.dom))
  const again = open(html)
  expect(savedHtml(again)).toBe(html)
  expect(arrived(html)).toEqual(gaps(again.view.dom))
  return html
}

const line = (text: string): string => `<p style="margin: 0px;">${text === '' ? '<br>' : text}</p>`

describe('the space between lines', () => {
  it('is none for what is typed, and a line for a blank one', () => {
    const at = open('')
    at.commands.insertContent('One')
    at.commands.enter()
    at.commands.insertContent('Two')
    at.commands.enter()
    at.commands.enter()
    at.commands.insertContent('Three')
    expect(saved(at)).toBe(line('One') + line('Two') + line('') + line('Three'))
  })

  it('counts a break that ends a paragraph as the line it opens', () => {
    const at = open('')
    at.commands.insertContent('One')
    at.commands.setHardBreak()
    expect(saved(at)).toBe(line('One<br><br>'))
  })

  it('is none between the items of a list made here', () => {
    const at = open('')
    at.commands.insertContent('One')
    at.commands.toggleBulletList()
    at.commands.splitListItem('listItem')
    at.commands.insertContent('Two')
    expect(saved(at)).toBe('<ul style="margin: 0px;"><li>One</li><li>Two</li></ul>')
  })

  it('stays as a message has it, edited or not', () => {
    const html =
      '<p>First</p><p>Second</p><table><tbody><tr><td>A</td></tr></tbody></table><ol><li>One</li><li><p>Two</p></li></ol>' +
      '<ul><li>Dot<ul><li>Under it</li></ul></li></ul><p style="margin: 0px 0px 8px;">Last</p>'
    expect(saved(open(html))).toBe(html)
    const at = open(html)
    at.commands.insertContentAt(at.state.doc.content.size - 1, '!')
    expect(saved(at)).toBe(html.replace('Last', 'Last!'))
  })

  it('goes on as it is around when an agent\'s draft is written on', () => {
    const at = open('<p>First</p>')
    at.commands.focus('end')
    at.commands.enter()
    at.commands.insertContent('Second')
    expect(saved(at)).toBe('<p>First</p><p>Second</p>')
  })

  it('stays around the headings a message has, each in its size', () => {
    const html =
      '<h1>One</h1><p>Text</p><h2 style="margin: 24px 0px 8px;">Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>' +
      '<ul><li><h3>In an item</h3></li><li><ul><li>Under none</li></ul></li></ul>'
    expect(saved(open(html))).toBe(html)
  })

  it('stays in a quote, whose look goes with it', () => {
    const html =
      '<p style="margin: 0px;">Hi</p><blockquote type="cite"><p>Theirs</p>' +
      '<blockquote style="margin: 0px 0px 0px 8px; padding-left: 8px; border-left: 1px solid;"><p>Older</p></blockquote></blockquote>'
    expect(saved(open(html))).toBe(html)
  })

  it.each([
    ['a break', '<br>'],
    ['a space that shows', '&nbsp;'],
  ])('is one line for a blank paragraph holding %s, whatever the space around it', (_name, held) => {
    for (const style of ['', ' style="margin: 0px;"']) {
      const html = `<p style="margin: 0px;">One</p><p${style}>${held}</p><p style="margin: 0px;">Two</p>`
      expect(saved(open(html))).toBe(html)
    }
  })

  it('takes lines written as blocks or breaks, as mail clients write them', () => {
    expect(saved(open('<div>One</div><div><br></div><div>Two<br></div>'))).toBe(line('One') + line('') + line('Two'))
    expect(saved(open('One<br>Two<br><div>Three</div>'))).toBe(line('One<br>Two') + line('Three'))
  })

  it('shows a paragraph saved with nothing in it as the blank line it was', () => {
    expect(saved(open('<p></p>'))).toBe(line(''))
  })

  it('is no line for a paragraph of a quote that shows nothing', () => {
    const quote = (inside: string): string => `<blockquote type="cite">${inside}</blockquote>`
    expect(saved(open(quote('<p>One</p><p> </p><p></p><p>Two</p>')))).toBe(quote('<p>One</p><p>Two</p>'))
  })

  it('is what a message insists on', () => {
    expect(saved(open('<p style="margin:0 !important">One</p>'))).toBe(line('One'))
  })

  it('counts a break in text of another look as well', () => {
    expect(saved(open('<p><b>One<br><br></b></p>'))).toBe('<p><strong>One<br></strong><br></p>')
  })

  it('never lets a message draw over the page around it', () => {
    expect(savedHtml(open('<p style="margin-top:-900px;position:fixed">One</p>'))).toBe('<p>One</p>')
  })

  it('leaves a colour with zeros in it as it is', () => {
    expect(savedHtml(open('<table><tbody><tr><td style="border-color: hsl(0, 0%, 80%)">A</td></tr></tbody></table>'))).toContain('rgb(204, 204, 204)')
  })

  it('leaves a row of empty cells a line high', () => {
    expect(saved(open('<table><tbody><tr><td></td><td></td></tr></tbody></table>'))).toBe('<table><tbody><tr><td><br></td><td></td></tr></tbody></table>')
  })
})

it('pastes a quote copied here with its blank lines', () => {
  const quote = `<blockquote type="cite">${line('One')}${line('')}${line('Two')}</blockquote>`
  const from = open(quote)
  const { dom } = from.view.serializeForClipboard(from.state.doc.slice(0, from.state.doc.content.size))
  const at = open('')
  // jsdom has no paste event of its own.
  at.view.pasteHTML(dom.innerHTML, new Event('paste') as ClipboardEvent)
  expect(saved(at)).toContain(quote)
})

it('pastes plain text a line each, the blank ones too', () => {
  const at = open('')
  at.view.dispatch(at.state.tr.replaceSelection(linesOf('One\r\n\r\nTwo\nThree', at.state.selection.$from)))
  expect(saved(at)).toBe(line('One') + line('') + line('Two') + line('Three'))
})
