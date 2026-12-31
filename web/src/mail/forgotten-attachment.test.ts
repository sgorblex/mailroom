import { describe, expect, it } from 'vitest'

import { trayPart } from './compose-form.ts'
import { forgottenAttachment } from './forgotten-attachment.ts'

const inText = (text: string) => forgottenAttachment({ html: null, text, tray: [] }, [])
const inHtml = (html: string) => forgottenAttachment({ html, text: '', tray: [] }, [])

describe('a forgotten attachment', () => {
  it.each([
    ['See the attached report.', 'attached'],
    ['The attachments are the minutes', 'attachments'],
    ['Please find enclosed the form', 'enclosed'],
    ['Allego il verbale.', 'Allego'],
    ['Trovi tutto in allegato', 'allegato'],
    ['Die Datei ist im Anhang.', 'Anhang'],
    ['Anbei die Rechnung', 'Anbei'],
    ['Die angeha\u0308ngte Datei', 'angehängte'],
    ['Die Rechnung finden Sie in der Anlage.', 'in der Anlage'],
  ])('is noticed in “%s”', (text, word) => {
    expect(inText(text)).toBe(word)
    expect(inHtml(`<p>Hi,</p><p>${text}</p>`)).toBe(word)
  })

  it.each([
    ['Nothing to add.'],
    ['The unattached and the reattached'],
    ['Die Anlage ist gebaut.'],
    ['See https://example.org/attachment/4'],
  ])('is not seen in “%s”', (text) => {
    expect(inText(text)).toBeNull()
    expect(inHtml(`<p>${text}</p>`)).toBeNull()
  })

  it('is none with something attached, or an image in the text', () => {
    const part = trayPart({ ref: 'r', part: '2', name: 'a.pdf', type: 'application/pdf', size: 1 })
    expect(forgottenAttachment({ html: null, text: 'Attached', tray: [part] }, [])).toBeNull()
    expect(inHtml('<p>Attached:</p><p><img src="cid:a@mailroom" alt=""></p>')).toBeNull()
  })

  it('is not looked for in the message answered, the one forwarded or the signature', () => {
    expect(inText('Thanks\n\nOn Monday, Attached Ltd wrote:\n> see attached\n> bye')).toBeNull()
    expect(inText('FYI\n\n---------- Forwarded message ---------\nFrom: A\n\nsee attached')).toBeNull()
    expect(inText('Hi\n\n-- \nMe\nNever open an attachment')).toBeNull()
    expect(inHtml('<p>Thanks</p><div>On Monday, Attached Ltd wrote:</div><blockquote type="cite"><p>see attached</p></blockquote>')).toBeNull()
    expect(inHtml('<p>FYI</p><div>---------- Forwarded message ---------<br>From: A</div><br><p>see attached</p><p><img src="cid:b"></p>')).toBeNull()
    expect(inHtml('<p>Hi</p><div data-mailroom-signature=""><p>Never open an attachment <img src="cid:l"></p></div>')).toBeNull()
  })

  it('is looked for below lines that only look like a header', () => {
    expect(inText('Da: Milano\nData: 3 maggio\nIn allegato il biglietto')).toBe('allegato')
  })

  it.each([
    ['From: Ada\nSent: Monday\nTo: Me\nSubject: Plan', '<p><b>From:</b> Ada<br><b>Sent:</b> Monday<br><b>To:</b> Me</p>'],
    ['-------- Forwarded Message --------\nSubject: Plan', '<div>-------- Forwarded Message --------</div><table><tr><td>Subject:</td></tr></table>'],
    ['Begin forwarded message:\n\nFrom: Ada', '<div>Begin forwarded message:</div><div>From: Ada</div>'],
  ])('is not looked for below “%s”', (text, html) => {
    expect(inText(`FYI\n\n${text}\n\nsee attached`)).toBeNull()
    expect(inHtml(`<p>FYI</p>${html}<p>see attached</p>`)).toBeNull()
  })

  it('is not looked for in a signature of the user’s with blank lines', () => {
    const signature = { id: 1, name: 'Me', html: '', text: 'Me\n\nNever open an attachment', default: true }
    expect(forgottenAttachment({ html: null, text: `Hi\n\n-- \n${signature.text}`, tray: [] }, [signature])).toBeNull()
  })

  it('is noticed in the line above a quote, which says no name, and with an odd character for an image', () => {
    expect(inText('As attached:\n> the plan')).toBe('attached')
    expect(inHtml('<p>Attached \uFFFC</p>')).toBe('Attached')
  })

  it('is noticed under a quote and beside a signature with an image', () => {
    expect(inText('> can you send it?\nAttached.\n\n-- \nMe')).toBe('Attached')
    expect(inHtml('<blockquote><p>can you?</p></blockquote><p>Attached.</p><div data-mailroom-signature=""><img src="cid:l"></div>')).toBe('Attached')
  })
})
