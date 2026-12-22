import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'

import type { Feature } from '@/api/auth.ts'

import { AppNavContext, type AppNav } from './app-nav-context.ts'
import { AppPages } from './app-pages.tsx'
import { navPages } from './nav-pages.ts'

async function renderPages(path: string, nav: Partial<AppNav['signOut']> = {}): Promise<{ list: HTMLElement; order: string[] }> {
  const order: string[] = []
  const value: AppNav = {
    pages: navPages(new Set<Feature>(['mail', 'filters']), false),
    signOut: { label: 'Sign out', icon: null, onSelect: () => order.push('sign out'), ...nav },
    suggestions: 2,
  }
  const rootRoute = createRootRoute({
    component: () => (
      <AppNavContext value={value}>
        <AppPages onSignOut={() => order.push('close')} />
      </AppNavContext>
    ),
    notFoundComponent: () => null,
  })
  vi.stubGlobal('scrollTo', vi.fn())
  render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [path] }) })} />)
  return { list: await screen.findByRole('navigation', { name: 'Main' }), order }
}

describe('the pages at the foot of a drawer', () => {
  it('has every page the header and the user menu do, and marks the one shown', async () => {
    const { list } = await renderPages('/mail')
    for (const name of [/^Mail/, /^Accounts/, /^Filters/, /^Activity/, /^Settings/]) {
      expect(within(list).getByRole('link', { name })).toBeInTheDocument()
    }
    expect(within(list).getByRole('link', { name: 'Mail' })).toHaveAttribute('aria-current', 'page')
    expect(within(list).getByRole('link', { name: /^Settings/ })).not.toHaveAttribute('aria-current')
    expect(within(list).getByRole('link', { name: /^Filters/ })).toHaveTextContent('2')
  })

  it('closes the drawer, then signs out', async () => {
    const { list, order } = await renderPages('/mail')
    await userEvent.click(within(list).getByRole('button', { name: 'Sign out' }))
    expect(order).toEqual(['close', 'sign out'])
  })

  it('does not sign out again while it is', async () => {
    const { list, order } = await renderPages('/mail', { disabledReason: 'Signing out…' })
    const button = within(list).getByRole('button', { name: 'Sign out' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(button)
    expect(order).toEqual([])
  })
})
