import { describe, expect, it } from 'vitest'

import type { Signature } from '@/api/accounts.ts'

import { defaultSignature, fromAddress, heldSignature, newMessageHtml, placeTextSignature, signaturesOf, signedHtml } from './signature.ts'

function signature(id: number, text: string, fields: Partial<Signature> = {}): Signature {
  return { id, name: text, html: `<p>${text}</p>`, text, default: false, ...fields }
}

const ME = signature(1, 'Me', { default: true })
const FULL = signature(2, 'Me, myself')
const ALIAS = signature(3, 'Alias $&')

describe('a signature', () => {
  it('is one of the address\'s, in any case, its default the one marked so', () => {
    const all = [{ address: 'Me@work.example', signatures: [FULL, ME] }]
    expect(signaturesOf(all, 'me@WORK.example')).toEqual([FULL, ME])
    expect(signaturesOf(all, 'bare@work.example')).toEqual([])
    expect(signaturesOf(all, null)).toEqual([])
    expect(defaultSignature([FULL, ME])).toBe(ME)
    expect(defaultSignature([FULL])).toBeNull()
  })

  it('goes from the default identity unless From names one', () => {
    const account = { identities: [{ address: 'a@x.org' }, { address: 'b@x.org', default: true }] } as Parameters<typeof fromAddress>[0]
    expect(fromAddress(account, null)).toBe('b@x.org')
    expect(fromAddress(account, 'a@x.org')).toBe('a@x.org')
  })

  it('starts a new message in its marked block, below room to write', () => {
    expect(newMessageHtml(ME)).toBe('<p style="margin: 0px;"><br></p><div data-mailroom-signature=""><p>Me</p></div>')
    expect(newMessageHtml(null)).toBe('')
  })

  it('takes the place of the one in plain text, known or edited, up to a blank line', () => {
    const rest = '\n\nOn Friday, Ana wrote:\n> Hello\n'
    for (const own of ['Me', 'Me, edited\nby hand']) {
      const text = `Hi\n\n-- \n${own}${rest}`
      expect(placeTextSignature(text, [ME], ALIAS, false)).toBe(`Hi\n\n-- \nAlias $&${rest}`)
      expect(placeTextSignature(text, [ME], null, false)).toBe(`Hi${rest}`)
    }
    expect(placeTextSignature('Hi\n\n-- \nMe\n', [ME], ALIAS, true)).toBe('Hi\n\n-- \nAlias $&\n')
  })

  it('goes above the quote or the forwarded message where plain text has none, else at the end', () => {
    const quote = 'On Friday, Ana wrote:\n> Hello\n> -- \n> Ana'
    const forwarded = '---------- Forwarded message ---------\nFrom: Ana\n\nHello\n\n-- \nAna'
    for (const original of [quote, forwarded]) {
      expect(placeTextSignature(`Hi\n\n${original}`, [], ME, false)).toBe(`Hi\n\n-- \nMe\n\n${original}`)
      expect(placeTextSignature(`Hi\n\n${original}`, [], null, false)).toBe(`Hi\n\n${original}`)
    }
    expect(placeTextSignature('Hi\n> there\n', [], ME, true)).toBe('Hi\n> there\n\n-- \nMe')
    expect(placeTextSignature('', [], ME, true)).toBe('\n\n-- \nMe')
  })
})

describe('what a body holds', () => {
  it('is told in plain text by the block standing whole, the longest', () => {
    const all = [ME, FULL]
    expect(heldSignature(all, { html: null, text: 'Hi\n\n-- \nMe, myself' })).toBe(FULL)
    expect(heldSignature(all, { html: null, text: 'Hi\n\n-- \nMe\n\nOn Friday' })).toBe(ME)
    expect(heldSignature(all, { html: null, text: 'Hi\n\n-- \nMe\n' })).toBe(ME)
    expect(heldSignature(all, { html: null, text: 'Hi\n\n-- \nMe, edited' })).toBe('edited')
    expect(heldSignature(all, { html: null, text: 'Hi\n\n> -- \n> Me' })).toBeNull()
  })

  it('goes from plain text to HTML in its block', () => {
    const text = 'Hi\n\n-- \nMe\n\nOn Friday'
    const block = '<div data-mailroom-signature=""><p>Me</p></div>'
    expect(signedHtml(text, [ME])).toBe(`<p style="margin: 0px;">Hi</p><p style="margin: 0px;"><br></p>${block}<p style="margin: 0px;"><br></p><p style="margin: 0px;">On Friday</p>`)
    expect(signedHtml('Hi\n\n-- \nMe', [ME])).toBe(`<p style="margin: 0px;">Hi</p><p style="margin: 0px;"><br></p>${block}`)
    expect(signedHtml('Hi', [ME])).toBe('<p style="margin: 0px;">Hi</p>')
    expect(signedHtml('Hi\n\n-- \nMe, edited', [ME])).toBe('<p style="margin: 0px;">Hi</p><p style="margin: 0px;"><br></p><div data-mailroom-signature=""><p style="margin: 0px;">Me, edited</p></div>')
  })
})
