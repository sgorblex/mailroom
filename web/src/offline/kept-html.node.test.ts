import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiRequestError } from '@/api/http.ts'

import { keptDocument, srcdocOf } from './kept-html.ts'

const POLICY =
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'sha256-abc='; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'"
const DARK = '<!doctype html>\n<html><head><meta charset="utf-8"><style>:root:not(:has(#mailroom-original:target)){color-scheme:dark}</style></head><body>Hi</body></html>'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('srcdocOf', () => {
  it("puts the document's policy at its head, less what only a header can say", () => {
    const srcdoc = srcdocOf({ html: DARK, policy: POLICY, dark: true }, false)
    expect(srcdoc).toContain(
      `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-abc='; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"><meta charset`,
    )
    expect(srcdoc).toContain('#mailroom-original:target')
  })

  it('shows the dark document in its own colours when asked', () => {
    expect(srcdocOf({ html: DARK, policy: POLICY, dark: true }, true)).toContain(':root:not(:has(#mailroom-original)){')
  })

  it('leaves a light document as it is, original colours or not', () => {
    const light = { html: '<html><head></head><body>#mailroom-original:target</body></html>', policy: null, dark: false }
    expect(srcdocOf(light, true)).toContain('#mailroom-original:target')
  })

  it('runs nothing when the answer carried no policy', () => {
    expect(srcdocOf({ html: DARK, policy: null, dark: true }, false)).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"`)
  })
})

describe('keptDocument', () => {
  it("reads the theme's document, else the other one", async () => {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('dark=1')
          ? new Response(JSON.stringify({ detail: { code: 'not_kept' } }), { status: 503 })
          : new Response('<html><head></head><body>light</body></html>', { headers: { 'Content-Security-Policy': POLICY } }),
      ),
    )
    vi.stubGlobal('fetch', fetch)
    const kept = await keptDocument('r1', true, new AbortController().signal)
    expect(kept.dark).toBe(false)
    expect(kept.html).toContain('light')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/mail/messages/r1/html?dark=1', '/api/v1/mail/messages/r1/html'])
  })

  it('throws the refusal when neither was kept', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ detail: { code: 'not_kept' } }), { status: 503 })))
    const refusal = await keptDocument('r1', false, new AbortController().signal).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ApiRequestError)
    expect((refusal as ApiRequestError).code).toBe('not_kept')
  })
})
