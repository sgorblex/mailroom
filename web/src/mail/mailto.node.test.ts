import { describe, expect, it } from 'vitest'

import { readMailto } from './mailto.ts'

const ada = { name: '', address: 'ada@x.org' }
const bob = { name: '', address: 'bob@x.org' }

describe('a mailto link', () => {
  it('is nothing else', () => {
    expect(readMailto('https://x.org')).toBeNull()
    expect(readMailto('new')).toBeNull()
  })

  it('fills the recipients, the subject and the body, decoded', () => {
    expect(readMailto('mailto:ada@x.org,bob@x.org?cc=Carol%20%3Ccarol@x.org%3E&bcc=dan@x.org&subject=Hello%20there&body=Line%201%0D%0ALine%202')).toEqual({
      to: [ada, bob],
      cc: [{ name: 'Carol', address: 'carol@x.org' }],
      bcc: [{ name: '', address: 'dan@x.org' }],
      subject: 'Hello there',
      body: 'Line 1\nLine 2',
    })
  })

  it('adds the to field to the addresses before it, each once', () => {
    expect(readMailto('mailto:ada@x.org?to=bob@x.org,ADA@x.org')?.to).toEqual([ada, bob])
  })

  it('may name no address at all', () => {
    expect(readMailto('mailto:?subject=Hi')).toEqual({ to: [], cc: [], bcc: [], subject: 'Hi', body: '' })
  })

  it('reads its field names in any case', () => {
    expect(readMailto('mailto:?Subject=Hi&BODY=Text')).toMatchObject({ subject: 'Hi', body: 'Text' })
  })

  it('ignores any other header, and what is not an address', () => {
    expect(readMailto('mailto:not-one?in-reply-to=%3Cid@x%3E&from=eve@x.org&attach=/etc/passwd&cc=bob@x.org')).toEqual({
      to: [],
      cc: [bob],
      bcc: [],
      subject: '',
      body: '',
    })
  })

  it('keeps a subject on one line, and the first subject and body only', () => {
    expect(readMailto('mailto:?subject=a%0D%0Ab&subject=c&body=one&body=two')).toMatchObject({ subject: 'a b', body: 'one' })
  })

  it('skips a field whose escapes are broken', () => {
    expect(readMailto('mailto:ada@x.org?subject=%E0%A4%A&body=ok')).toMatchObject({ to: [ada], subject: '', body: 'ok' })
  })
})
