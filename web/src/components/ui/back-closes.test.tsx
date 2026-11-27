import { StrictMode, useState, type ReactElement } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SheetClose } from '@/components/ui/back-closes.ts'
import { Sheet } from '@/components/ui/sheet.tsx'

/** How many sheets the window's history entry says are open over the page. */
function sheets(): unknown {
  const state = window.history.state as Record<string, unknown> | null
  return state?.['mailroomSheets']
}

/** A button opening a sheet whose choices are the test's: `choices(close)` renders them. */
function Opener({ name, choices }: { name: string; choices: (close: SheetClose) => ReactElement }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        Open {name}
      </button>
      {open && (
        <Sheet
          label={name}
          onClose={() => {
            setOpen(false)
          }}
        >
          {choices}
        </Sheet>
      )}
    </>
  )
}

function choice(label: string, close: SheetClose, then?: () => void): ReactElement {
  return (
    <button
      type="button"
      onClick={() => {
        close(then)
      }}
    >
      {label}
    </button>
  )
}

afterEach(async () => {
  cleanup()
  await waitFor(() => {
    if (sheets() !== undefined) {
      throw new Error('a sheet left its history entry behind')
    }
  })
  vi.restoreAllMocks()
})

describe('useBackCloses on the window history', () => {
  it('goes back once and runs the choice once on a double tap', async () => {
    const back = vi.spyOn(window.history, 'back')
    const chosen = vi.fn()
    render(<Opener name="Actions" choices={(close) => choice('Rename', close, chosen)} />)
    await userEvent.click(screen.getByRole('button', { name: 'Open Actions' }))
    expect(sheets()).toBe(1)
    const rename = screen.getByRole('button', { name: 'Rename' })
    act(() => {
      rename.click()
      rename.click()
    })
    await waitFor(() => {
      expect(chosen).toHaveBeenCalledOnce()
    })
    expect(back).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('goes back once and runs `then` once when the caller unmounts the sheet before Back lands', async () => {
    const back = vi.spyOn(window.history, 'back')
    const then = vi.fn()
    let close: SheetClose = () => undefined
    const { rerender } = render(
      <Sheet label="Actions" onClose={() => undefined}>
        {(given) => {
          close = given
          return <p>Choices</p>
        }}
      </Sheet>,
    )
    expect(sheets()).toBe(1)
    act(() => {
      close(then)
    })
    rerender(<p>Gone</p>)
    await waitFor(() => {
      expect(then).toHaveBeenCalledOnce()
    })
    // The unmount's own drop of the entry finds the pending Back taking it.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(back).toHaveBeenCalledOnce()
    expect(then).toHaveBeenCalledOnce()
  })

  it('keeps one entry when Strict Mode mounts the sheet twice', async () => {
    const push = vi.spyOn(window.history, 'pushState')
    render(
      <StrictMode>
        <Opener name="Actions" choices={(close) => choice('Done', close)} />
      </StrictMode>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Open Actions' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sheets()).toBe(1)
    expect(push).toHaveBeenCalledOnce()
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(sheets()).toBeUndefined()
  })

  it('stacks a sheet opened from a sheet, Back closing the top one only', async () => {
    render(<Opener name="Outer" choices={() => <Opener name="Inner" choices={(close) => choice('Done', close)} />} />)
    await userEvent.click(screen.getByRole('button', { name: 'Open Outer' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open Inner' }))
    expect(sheets()).toBe(2)
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Inner' })).toBeNull()
    })
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument()
    expect(sheets()).toBe(1)
    window.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it("opens a sheet from a sheet's choice in the entry the first one left", async () => {
    function Chained(): ReactElement {
      const [second, setSecond] = useState(false)
      return (
        <>
          <Opener
            name="First"
            choices={(close) =>
              choice('Next', close, () => {
                setSecond(true)
              })
            }
          />
          {second && (
            <Sheet
              label="Second"
              onClose={() => {
                setSecond(false)
              }}
            >
              {(close) => choice('Done', close)}
            </Sheet>
          )}
        </>
      )
    }
    const push = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back')
    render(<Chained />)
    await userEvent.click(screen.getByRole('button', { name: 'Open First' }))
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByRole('dialog', { name: 'Second' })
    expect(screen.queryByRole('dialog', { name: 'First' })).toBeNull()
    expect(sheets()).toBe(1)
    // The first sheet's entry was gone over, then the second's pushed in its place.
    expect(back).toHaveBeenCalledOnce()
    expect(push).toHaveBeenCalledTimes(2)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })
})

/** `ui` on page `/a` of a router of its own, with a page `/b` too; its history. */
function renderRouted(ui: ReactElement): RouterHistory {
  const root = createRootRoute({ component: Outlet })
  const a = createRoute({ getParentRoute: () => root, path: '/a', component: () => ui })
  const b = createRoute({ getParentRoute: () => root, path: '/b', component: () => <p>Page b</p> })
  const history = createMemoryHistory({ initialEntries: ['/a'] })
  const router = createRouter({ routeTree: root.addChildren([a, b]), history })
  vi.stubGlobal('scrollTo', vi.fn())
  render(<RouterProvider router={router} />)
  return history
}

function routedDepth(history: RouterHistory): unknown {
  return (history.location.state as unknown as Record<string, unknown>)['mailroomSheets']
}

describe('useBackCloses in the router', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pushes its entry through the router, and a navigating choice lands after it', async () => {
    const pages: { history?: RouterHistory } = {}
    const history = renderRouted(
      <Opener
        name="Actions"
        choices={(close) =>
          choice('Go to b', close, () => {
            pages.history?.push('/b')
          })
        }
      />,
    )
    pages.history = history
    await userEvent.click(await screen.findByRole('button', { name: 'Open Actions' }))
    expect(routedDepth(history)).toBe(1)
    expect(history.length).toBe(2)
    await userEvent.click(screen.getByRole('button', { name: 'Go to b' }))
    await screen.findByText('Page b')
    // The sheet's entry was gone over before the page was pushed: /a, then /b.
    expect(history.length).toBe(2)
    act(() => {
      history.back()
    })
    await screen.findByRole('button', { name: 'Open Actions' })
    expect(history.location.pathname).toBe('/a')
    expect(history.canGoBack()).toBe(false)
  })

  it('closes on a page pushed over it, and Back passes over the entry it left', async () => {
    const history = renderRouted(<Opener name="Actions" choices={(close) => choice('Done', close)} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open Actions' }))
    expect(routedDepth(history)).toBe(1)
    // A notification's click, say: a page pushed from outside the sheet.
    act(() => {
      history.push('/b')
    })
    await screen.findByText('Page b')
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => {
      history.back()
    })
    await screen.findByRole('button', { name: 'Open Actions' })
    // One Back: the sheet's entry, left behind, was gone over too.
    expect(routedDepth(history)).toBeUndefined()
    expect(history.canGoBack()).toBe(false)
  })

  it('closes on Back', async () => {
    const history = renderRouted(<Opener name="Actions" choices={(close) => choice('Done', close)} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open Actions' }))
    act(() => {
      history.back()
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(history.canGoBack()).toBe(false)
  })
})
