import { describe, expect, it } from 'vitest'

import { heldSignature, isEditable } from './signature.ts'

describe('the rich editor', () => {
  it('opens the signatures it can hold, as it writes them', () => {
    for (const html of [
      '',
      '<p style="margin:0px">Me</p><p style="margin: 0px 0px 8px; margin-top: 4px">At work</p><ul style="margin: 0"><li>one</li></ul>',
      '<p>Me, <strong>at <em>work</em></strong><br>+39 02</p><hr>',
      '<ul><li><p>one</p></li></ul><ol start="2"><li>two</li></ol>',
      '<blockquote type="cite"><p><a href="https://x.example" target="_blank" rel="noopener">x</a></p></blockquote>',
    ]) {
      expect(isEditable(html)).toBe(true)
    }
  })

  it('leaves alone those it would lose something of', () => {
    for (const html of [
      '<table><tbody><tr><td>Me</td></tr></tbody></table>',
      '<p style="color:#c00">Me</p>',
      '<p style="margin:0;color:#c00">Me</p>',
      '<p style="margin-top:-40px">Me</p>',
      '<p><span style="font-size:11px">Me</span></p>',
      '<div>Me</div><div>Acme</div>',
      '<pre>Me</pre>',
      '<p>Me <img src="cid:logo" alt=""></p>',
    ]) {
      expect(isEditable(html)).toBe(false)
    }
  })
})

describe('what a rich body holds', () => {
  it('is the signature alike but for where its images are, a draft keeping them as parts', () => {
    const card = (id: number, image: string, colour: string) => ({
      id,
      name: String(id),
      html: `<p style="color:${colour}">Me <img src="${image}" alt=""></p>`,
      text: 'Me',
      default: false,
    })
    const all = [card(1, 'data:image/png;base64,AA==', 'red'), card(2, 'data:image/png;base64,AA==', 'blue')]
    const body = (html: string) => ({ html: `<p>Hi</p><div data-mailroom-signature="">${html}</div>`, text: '' })
    expect(heldSignature(all, body(card(0, 'cid:logo', 'blue').html))).toBe(all[1])
    expect(heldSignature(all, body('<p>You</p>'))).toBe('edited')
  })
})
