import { afterEach, describe, expect, it, vi } from 'vitest'

import { ACCOUNT_COLOURS } from '@/api/accounts.ts'

import { accountIcon, fillOf, initialOf } from './account-icon.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("an account's icon", () => {
  it("takes the name's first letter or digit, upper case", () => {
    expect(['work', '  élan', '(old) mail', '2nd', '🎻', ''].map(initialOf)).toEqual(['W', 'É', 'O', '2', '🎻', ''])
  })

  it('has a fill of its own for every colour an account can have, and one for none', () => {
    const fills = [...ACCOUNT_COLOURS, null].map(fillOf)
    expect(new Set(fills).size).toBe(ACCOUNT_COLOURS.length + 1)
  })

  it('is none where the browser cannot draw it', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    expect(await accountIcon('Work', 'teal')).toBeNull()
  })
})
