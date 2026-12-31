import { useState, type ReactElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Pencil, Trash2 } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Menu } from '@/components/ui/menu.tsx'

function Harness({ onRename = () => undefined }: { onRename?: () => void }): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          setAnchor(event.currentTarget)
        }}
      >
        Open
      </button>
      {anchor !== null && (
        <Menu
          label="Folder actions"
          anchor={anchor}
          onClose={() => {
            setAnchor(null)
          }}
          items={[
            { label: 'Rename', icon: <Pencil aria-hidden="true" />, onSelect: onRename },
            { label: 'Delete', icon: <Trash2 aria-hidden="true" />, destructive: true, onSelect: () => undefined },
          ]}
        />
      )}
    </>
  )
}

/** A phone's window: below `md`, as `matchMedia` answers it. */
function onPhone(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: !query.includes('min-width'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

/** How many sheets the history entry says are open over the page. */
function sheets(): unknown {
  const state = window.history.state as Record<string, unknown> | null
  return state?.['mailroomSheets']
}

/** The menu, once opened: named itself on a desktop, by its sheet's dialog on a phone. */
async function open(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: 'Open' }))
  const sheet = screen.queryByRole('dialog', { name: 'Folder actions' })
  return sheet === null ? screen.getByRole('menu', { name: 'Folder actions' }) : within(sheet).getByRole('menu')
}

afterEach(async () => {
  vi.unstubAllGlobals()
  // A sheet still open when the test ends drops its history entry as it unmounts.
  cleanup()
  await waitFor(() => {
    if (sheets() !== undefined) {
      throw new Error('a sheet left its history entry behind')
    }
  })
})

describe('Menu', () => {
  it('stays open while it scrolls itself, and closes when the page does', async () => {
    render(<Harness />)
    const menu = await open()
    fireEvent.scroll(menu)
    expect(menu).toBeInTheDocument()
    fireEvent.scroll(document)
    expect(menu).not.toBeInTheDocument()
  })

  it('is a popover on a desktop', async () => {
    render(<Harness />)
    const menu = await open()
    expect(menu.closest('dialog')).toBeNull()
    expect(menu).toHaveClass('fixed')
  })

  it('is a bottom sheet titled with its label on a phone', async () => {
    onPhone()
    render(<Harness />)
    const menu = await open()
    const sheet = screen.getByRole('dialog', { name: 'Folder actions' })
    expect(sheet).toContainElement(menu)
    expect(within(sheet).getByText('Folder actions')).toBeVisible()
    // Named once, by the dialog: not announced twice.
    expect(menu).not.toHaveAccessibleName()
    expect(sheets()).toBe(1)
  })

  it('gives each entry a name, an icon and, on a phone, a 44 px target', async () => {
    onPhone()
    render(<Harness />)
    const menu = await open()
    const entries = within(menu).getAllByRole('menuitem')
    expect(entries.map((entry) => entry.textContent)).toEqual(['Rename', 'Delete'])
    for (const entry of entries) {
      expect(entry.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
      expect(entry).toHaveClass('min-h-11')
    }
    expect(entries[1]).toHaveClass('text-destructive')
  })

  it('closes on Back on a phone, giving focus back', async () => {
    onPhone()
    render(<Harness />)
    await open()
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it('gives focus back when a tap on the scrim or Tab closes the sheet', async () => {
    onPhone()
    render(<Harness />)
    await open()
    await userEvent.click(screen.getByRole('dialog', { name: 'Folder actions' }))
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
    await open()
    await userEvent.tab()
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it.each([
    ['a desktop', () => undefined],
    ['a phone', onPhone],
  ])('closes on Escape and gives focus back on %s', async (_, setUp) => {
    setUp()
    render(<Harness />)
    const menu = await open()
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it('runs a choice once the sheet and its history entry are gone', async () => {
    onPhone()
    const onRename = vi.fn(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(sheets()).toBeUndefined()
    })
    render(<Harness onRename={onRename} />)
    const menu = await open()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }))
    await waitFor(() => {
      expect(onRename).toHaveBeenCalledOnce()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })
})
