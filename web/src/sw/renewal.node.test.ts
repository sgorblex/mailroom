import { describe, expect, it } from 'vitest'

import { base64url, choicesFor, renewalBody } from './renewal.ts'

describe('a subscription its push service renewed', () => {
  const key = Uint8Array.from([4, 255, 251, 0, 62, 63]).buffer
  const renewed: PushSubscriptionJSON = {
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/new',
    keys: { p256dh: 'p256dh-of-the-browser', auth: 'auth-secret' },
  }

  it('is posted as the device it replaces, with the key it was made with', () => {
    expect(base64url(key)).toBe('BP_7AD4_')
    expect(renewalBody(renewed, key, 'https://updates.push.services.mozilla.com/wpush/v2/old')).toEqual({
      endpoint: renewed.endpoint,
      keys: renewed.keys,
      application_server_key: 'BP_7AD4_',
      replaces: 'https://updates.push.services.mozilla.com/wpush/v2/old',
    })
  })

  it('carries the choices it is given, and names no endpoint it does not replace', () => {
    expect(renewalBody(renewed, null, renewed.endpoint ?? null, { hide_content: true })).toEqual({
      endpoint: renewed.endpoint,
      keys: renewed.keys,
      hide_content: true,
    })
    expect(renewalBody({ endpoint: renewed.endpoint }, key, null)).toBeNull()
  })

  it("carries the signed-in user's remembered choices, and none for a user who did not turn push on here", () => {
    const remembered = { alice: { hide_content: true, label: 'Laptop' }, bob: { hide_content: false, label: null } }
    expect(choicesFor(remembered, 'alice')).toEqual({ hide_content: true, label: 'Laptop' })
    expect(choicesFor(remembered, 'bob')).toEqual({ hide_content: false })
    expect(choicesFor(remembered, 'carol')).toBeNull()
    expect(choicesFor(null, 'carol')).toEqual({})
  })
})
