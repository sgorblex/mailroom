import { useState, type ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AlarmClock } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Menu } from '@/components/ui/menu.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'
import { Buttons } from '@/mail/dialog-buttons.tsx'

function Harness({ onPick = () => undefined }: { onPick?: () => void }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        Open
      </button>
      {open && (
        <ResponsiveDialog
          label="Snooze until"
          onCancel={() => {
            setOpen(false)
          }}
        >
          {(close) => (
            <button
              type="button"
              onClick={() => {
                close(onPick)
              }}
            >
              Tomorrow
            </button>
          )}
        </ResponsiveDialog>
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

function sheets(): unknown {
  const state = window.history.state as Record<string, unknown> | null
  return state?.['mailroomSheets']
}

/** Escape on a dialog, as the browser reports it (jsdom does not). */
function escape(dialog: HTMLElement): void {
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
}

async function open(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: 'Open' }))
  return screen.getByRole('dialog', { name: 'Snooze until' })
}

afterEach(async () => {
  vi.unstubAllGlobals()
  cleanup()
  await waitFor(() => {
    if (sheets() !== undefined) {
      throw new Error('a sheet left its history entry behind')
    }
  })
})

describe('ResponsiveDialog', () => {
  it('is the centred dialog on a desktop, adding no history entry', async () => {
    render(<Harness />)
    const dialog = await open()
    expect(dialog).toHaveClass('m-auto')
    expect(dialog.querySelector('[data-sheet]')).toBeNull()
    expect(sheets()).toBeUndefined()
  })

  it('is a bottom sheet on a phone, which Back closes', async () => {
    onPhone()
    render(<Harness />)
    const dialog = await open()
    expect(dialog).toHaveClass('mt-auto', 'mb-0')
    expect(dialog.querySelector('[data-sheet]')).not.toBeNull()
    expect(sheets()).toBe(1)
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('keeps a gutter on a narrow window, whatever its size', async () => {
    render(<Harness />)
    const dialog = await open()
    // A class's max-width replaces the browser's, which kept one: each size caps itself again.
    expect(dialog.className).toContain('max-w-[min(28rem,calc(100vw-2rem))]')
    expect(dialog.className).not.toMatch(/(^|\s)max-w-md(\s|$)/)
  })

  it.each([
    ['a desktop', () => undefined],
    ['a phone', onPhone],
  ])('gives focus back to its opener when Escape closes it on %s', async (_, setUp) => {
    setUp()
    render(<Harness />)
    escape(await open())
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it('gives focus back to its opener when Back closes its sheet', async () => {
    onPhone()
    render(<Harness />)
    await open()
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it.each([
    ['a desktop', () => undefined],
    ['a phone', onPhone],
  ])('gives focus back to the anchor of the menu it was opened from on %s', async (_, setUp) => {
    setUp()
    render(<FromMenu />)
    await userEvent.click(screen.getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Snooze' }))
    escape(await screen.findByRole('dialog', { name: 'Snooze until' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus()
  })

  it('runs a choice and closes on a desktop', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Tomorrow' }))
    expect(onPick).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('runs a choice once the sheet and its history entry are gone on a phone', async () => {
    onPhone()
    const onPick = vi.fn(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(sheets()).toBeUndefined()
    })
    render(<Harness onPick={onPick} />)
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Tomorrow' }))
    await waitFor(() => {
      expect(onPick).toHaveBeenCalledOnce()
    })
  })

  it.each([
    ['a desktop', () => undefined],
    ['a phone', onPhone],
  ])('runs a choice once on a double tap on %s', async (_, setUp) => {
    setUp()
    const back = vi.spyOn(window.history, 'back')
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    const dialog = await open()
    const tomorrow = within(dialog).getByRole('button', { name: 'Tomorrow' })
    act(() => {
      tomorrow.click()
      tomorrow.click()
    })
    await waitFor(() => {
      expect(onPick).toHaveBeenCalledOnce()
    })
    expect(back).toHaveBeenCalledTimes(setUp === onPhone ? 1 : 0)
    back.mockRestore()
  })

  it.each([
    ['a desktop', () => undefined],
    ['a phone', onPhone],
  ])('keeps a saving form open on %s: Cancel waits, Escape does nothing', async (_, setUp) => {
    setUp()
    const save = deferred()
    const onDone = vi.fn()
    render(<SavingForm save={save.promise} onDone={onDone} />)
    const dialog = await openForm()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(dialog).toBeInTheDocument()
    await act(async () => {
      save.resolve(undefined)
      await save.promise
    })
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledOnce()
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does nothing more when a save lands after Back closed its sheet', async () => {
    onPhone()
    const save = deferred()
    const onDone = vi.fn()
    render(<SavingForm save={save.promise} onDone={onDone} />)
    const dialog = await openForm()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    await act(async () => {
      save.resolve(undefined)
      await save.promise
    })
    expect(onDone).not.toHaveBeenCalled()
  })
})

/** A menu whose Snooze opens the picker, as a message's More menu does. */
function FromMenu(): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [picking, setPicking] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          setAnchor(event.currentTarget)
        }}
      >
        More
      </button>
      {anchor !== null && (
        <Menu
          label="More actions"
          anchor={anchor}
          onClose={() => {
            setAnchor(null)
          }}
          items={[
            {
              label: 'Snooze',
              icon: <AlarmClock aria-hidden="true" />,
              onSelect: () => {
                setPicking(true)
              },
            },
          ]}
        />
      )}
      {picking && (
        <ResponsiveDialog
          label="Snooze until"
          onCancel={() => {
            setPicking(false)
          }}
        >
          <button type="button">Tomorrow</button>
        </ResponsiveDialog>
      )}
    </>
  )
}

/** A short form whose save waits for `save`, then closes and calls `onDone`. */
function SavingForm({ save, onDone }: { save: Promise<undefined>; onDone: () => void }): ReactElement {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        Open form
      </button>
      {open && (
        <ResponsiveDialog
          label="Rename"
          busy={busy}
          onCancel={() => {
            setOpen(false)
          }}
        >
          {(close) => (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                setBusy(true)
                void save.then(() => {
                  close(onDone)
                })
              }}
            >
              <Buttons
                cancel="Cancel"
                confirm="Save"
                disabled={busy}
                busy={busy}
                onCancel={() => {
                  close()
                }}
              />
            </form>
          )}
        </ResponsiveDialog>
      )}
    </>
  )
}

async function openForm(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: 'Open form' }))
  return screen.getByRole('dialog', { name: 'Rename' })
}

/** A promise and what settles it. */
function deferred(): { promise: Promise<undefined>; resolve: (value: undefined) => void } {
  let resolve: (value: undefined) => void = () => undefined
  const promise = new Promise<undefined>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}
