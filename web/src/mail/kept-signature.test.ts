import { describe, expect, it } from 'vitest'

import { pastedHtml } from './kept-signature.ts'

describe('pasted HTML', () => {
  it('keeps the signature block the editor holds, as when a body is cut and pasted back', () => {
    const html = '<p>Hi</p><div data-mailroom-signature=""><p>Me, <strong>at work</strong></p></div>'
    expect(pastedHtml(html)).toBe(html)
  })

  it('leaves no block to keep as it is: that HTML would go in the message unread', () => {
    for (const mark of ['data-mailroom-signature', 'DATA-Mailroom-Signature']) {
      const pasted = pastedHtml(`<p>Hi</p><div ${mark}><img src="x" onerror="alert(1)">Me</div>`)
      expect(pasted.toLowerCase()).not.toContain('data-mailroom-signature')
      expect(pasted).toContain('Me')
    }
  })
})
