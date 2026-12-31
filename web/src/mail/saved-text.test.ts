import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { bodyNodes } from './body-nodes.ts'
import { savedHtml } from './saved-html.ts'
import { insertSavedText } from './saved-text.ts'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

const line = (inside: string): string => `<p style="margin: 0px;">${inside}</p>`
const TWO = line('Dear all,') + line('<strong>thanks</strong>')

/** The message `html` once `saved` is put where `|` is, and typed after; between two, in place of what they hold. */
function inserted(html: string, saved: string): string {
  editor?.destroy()
  editor = new Editor({ element: document.createElement('div'), extensions: bodyNodes, content: html })
  const marks: number[] = []
  editor.state.doc.descendants((node, pos) => {
    for (const { index } of node.text?.matchAll(/\|/g) ?? []) marks.push(pos + index)
  })
  const [from = 0, to = from] = marks
  const chain = editor.chain()
  if (marks.length > 1) chain.deleteRange({ from: to, to: to + 1 })
  chain.deleteRange({ from, to: from + 1 }).setTextSelection({ from, to: marks.length > 1 ? to - 1 : from }).run()
  insertSavedText(editor, saved)
  editor.view.dispatch(editor.state.tr.insertText('!'))
  return savedHtml(editor)
}

describe('a saved text', () => {
  it('of one paragraph goes in the line, with its look', () => {
    expect(inserted(line('Hi | there'), line('<strong>dear</strong> friend'))).toBe(line('Hi <strong>dear</strong> friend! there'))
  })

  it.each([
    ['in place of a blank line', line('|') + line('End'), TWO.replace('thanks', 'thanks!') + line('End')],
    ['below the line it ends', line('Hi|') + line('End'), line('Hi') + TWO.replace('thanks', 'thanks!') + line('End')],
    ['above the line it starts', line('|End'), TWO.replace('thanks', 'thanks!') + line('End')],
    ['between the halves of a line', line('Hi|End'), line('Hi') + TWO.replace('thanks', 'thanks!') + line('End')],
    ['in place of the text selected', line('Hi|this|End'), line('Hi') + TWO.replace('thanks', 'thanks!') + line('End')],
  ])('of more goes %s, the cursor after it', (_where, html, expected) => {
    expect(inserted(html, TWO)).toBe(expected)
  })

  it('ending in a line across the message has the cursor below it', () => {
    const across = `${line('Hello')}<hr>`
    expect(inserted(line('|'), across)).toBe(`${line('Hello')}<hr>${line('!')}`)
    expect(inserted(line('|') + line('End'), across)).toBe(`${line('Hello')}<hr>${line('!End')}`)
  })

  it('goes in a quote and in a cell', () => {
    expect(inserted(`<blockquote type="cite">${line('Hi|')}</blockquote>`, TWO)).toBe(`<blockquote type="cite">${line('Hi')}${TWO.replace('thanks', 'thanks!')}</blockquote>`)
    expect(inserted('<table><tbody><tr><td>|</td><td>B</td></tr></tbody></table>', TWO)).toContain(`<td>${TWO.replace('thanks', 'thanks!')}</td><td>B</td>`)
  })

  it('keeps its lists and tables', () => {
    const list = '<ul><li>One</li><li>Two</li></ul>'
    expect(inserted(line('|'), list)).toBe(list.replace('Two', 'Two!'))
    expect(inserted('<ul><li>Zero</li><li>|</li></ul>', list)).toBe('<ul><li>Zero</li><li>One</li><li>Two!</li></ul>')
    expect(inserted('<ol><li>|</li></ol>', list)).toBe('<ol><li><ul><li>One</li><li>Two!</li></ul></li></ol>')
    expect(inserted(line('|'), `${line('See:')}<table><tbody><tr><td>A</td></tr></tbody></table>`)).toContain('<table><tbody><tr><td>A!</td></tr></tbody></table>')
  })
})
