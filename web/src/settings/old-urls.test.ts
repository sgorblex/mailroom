import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'

import { routeTree } from '@/router.tsx'

/** Where the app's router takes `path` to, without rendering anything. */
async function landing(path: string): Promise<string> {
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) })
  await router.load()
  await expect.poll(() => router.state.location.pathname).not.toBe(path.split(/[?#]/)[0])
  const { pathname, searchStr, hash } = router.state.location
  return `${pathname}${searchStr}${hash === '' ? '' : `#${hash}`}`
}

describe('the pages the settings replaced', () => {
  it.each([
    // The settings themselves: General on a desktop, the menu on a phone.
    ['/profile', '/settings'],
    ['/profile#account', '/settings/security'],
    ['/profile#appearance', '/settings/appearance'],
    ['/profile#mail', '/settings/reading'],
    ['/profile#sending', '/settings/writing'],
    ['/profile#apps', '/settings/apps'],
    ['/profile#nowhere', '/settings'],
    // Where the API sent a sign-in link back, with why it failed.
    ['/profile?sso_error=identity_taken', '/settings/security?sso_error=identity_taken'],
    ['/accounts', '/settings/accounts'],
    ['/accounts#index', '/settings/accounts#index'],
  ])('sends %s to %s', async (from, to) => {
    expect(await landing(from)).toBe(to)
  })
})
