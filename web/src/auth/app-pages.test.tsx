import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Feature } from '@/api/auth.ts'

import { AppNavContext, type AppNav } from './app-nav-context.ts'
import { AppPages } from './app-pages.tsx'
import { DrawerButton } from './drawer-button.tsx'
import { navPages } from './nav-pages.ts'

async function renderPages(path: string, nav: Partial<AppNav['signOut']> = {}, whole = false): Promise<{ list: HTMLElement; order: string[] }> {
  const order: string[] = []
  const value: AppNav = {
    pages: navPages(new Set<Feature>(['mail', 'filters']), false),
    signOut: { label: 'Sign out', icon: null, onSelect: () => order.push('sign out'), ...nav },
    suggestions: 2,
  }
  const rootRoute = createRootRoute({
    component: () => (
      <AppNavContext value={value}>
        <AppPages whole={whole} onSignOut={() => order.push('close')} />
      </AppNavContext>
    ),
    notFoundComponent: () => null,
  })
  vi.stubGlobal('scrollTo', vi.fn())
  render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [path] }) })} />)
  return { list: await screen.findByRole('navigation', { name: 'Main' }), order }
}

/** Lays the drawer out `height` high, a row each 42 px and 25 px around them. */
function layOut(height: number): void {
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn()
    disconnect = vi.fn()
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height)
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return [...(this.parentElement?.children ?? [])].indexOf(this) * 42
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'NAV' ? 25 : 0
  })
}

const rowsOf = (list: HTMLElement): (string | null)[] => within(list).getAllByRole('listitem').map((row) => row.textContent)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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

  it('takes a quarter of the drawer at most, the rest under More', async () => {
    // 175 px, 150 of them for rows.
    layOut(700)
    const { list, order } = await renderPages('/mail')
    expect(rowsOf(list)).toEqual(['Mail', expect.stringMatching(/^Filters/), 'More'])

    // From the keyboard too, as the app's other menu buttons.
    within(list).getByRole('button', { name: 'More' }).focus()
    await userEvent.keyboard('{ArrowDown}')
    const menu = screen.getByRole('menu', { name: 'More' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Accounts', 'Activity', 'Settings', 'API status', 'Sign out'])
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    expect(order).toEqual(['close', 'sign out'])
  })

  it('keeps a page and More on a low window, and shows them all where they fit', async () => {
    layOut(300)
    const low = await renderPages('/mail')
    // With the count of the Filters under it.
    expect(rowsOf(low.list)).toEqual(['Mail', expect.stringMatching(/^More2/)])
    cleanup()

    layOut(1300)
    const high = await renderPages('/mail')
    expect(within(high.list).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(within(high.list).queryByRole('button', { name: 'More' })).not.toBeInTheDocument()
  })

  it('lists them all where the drawer has nothing else, however low', async () => {
    layOut(300)
    const { list } = await renderPages('/filters', {}, true)
    expect(rowsOf(list)).toEqual(['Mail', expect.stringMatching(/^Filters/), 'Accounts', 'Activity', 'Settings', 'API status', 'Sign out'])
  })
})

describe('☰', () => {
  const button = (suggestions: number): HTMLElement => {
    render(
      <AppNavContext value={{ pages: [], signOut: { label: 'Sign out', icon: null, onSelect: vi.fn() }, suggestions }}>
        <DrawerButton label="Menu" open={false} onOpen={vi.fn()} />
      </AppNavContext>,
    )
    return screen.getByRole('button', { name: 'Menu' })
  }

  it('says that filter suggestions are open, whose count is in the drawer', () => {
    expect(button(2)).toHaveAccessibleDescription('2 filter suggestions')
  })

  it('says nothing with none', () => {
    expect(button(0)).not.toHaveAccessibleDescription()
  })
})
