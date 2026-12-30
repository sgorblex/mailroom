import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { pageOutdated } from '@/lib/build-version.ts'

vi.mock('@/lib/build-version.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/build-version.ts')>()),
  PAGE_SHA: '1111111aaaa',
}))

const { BuildInfo } = await import('./build-info.tsx')

function serve(gitSha: string): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ version: '0.18.0', git_sha: gitSha, git_branch: 'main', deploy_env: 'production' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pageOutdated', () => {
  it('is true only when both commits are known and differ', () => {
    expect(pageOutdated('abc', 'abc')).toBe(false)
    expect(pageOutdated('abc', 'def')).toBe(true)
    expect(pageOutdated('', 'def')).toBe(false)
    expect(pageOutdated('abc', '')).toBe(false)
  })
})

describe('BuildInfo', () => {
  it("names the server's version and commit, and nothing more when the page is that build", async () => {
    serve('1111111aaaa')
    render(<BuildInfo />)
    expect(await screen.findByText('Mailroom 0.18.0, commit 1111111')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
  })

  it('says the page is an older build, and reloads it on the button', async () => {
    serve('2222222bbbb')
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    render(<BuildInfo />)
    expect(await screen.findByText(/This page is an older build than the server's\./)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => { expect(reload).toHaveBeenCalled(); })
  })

  it('shows the version alone when the server does not know its commit', async () => {
    serve('')
    render(<BuildInfo />)
    expect(await screen.findByText('Mailroom 0.18.0')).toBeInTheDocument()
  })
})
