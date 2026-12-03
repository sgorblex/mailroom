import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { PaletteButton, PaletteHost } from './palette-host.tsx'

// The palette's own chunk does not load (a deploy replaced it, the network dropped).
vi.mock('./command-palette.tsx', () => {
  throw new Error('chunk failed')
})

describe('the command palette whose code could not load', () => {
  it('says so when asked for, tries again each time, and leaves Ctrl+K to the browser', async () => {
    const onFailure = vi.fn()
    render(
      <PaletteHost onFailure={onFailure}>
        <PaletteButton />
      </PaletteHost>,
    )
    // Read ahead at once: failing then says nothing, nobody asked yet.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(onFailure).not.toHaveBeenCalledWith(expect.any(String))

    const keys = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
    fireEvent(document.body, keys)
    expect(keys.defaultPrevented).toBe(false)
    await waitFor(() => {
      expect(onFailure).toHaveBeenCalledWith('The command palette could not load; try again.')
    })

    onFailure.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Open the command palette' }))
    await waitFor(() => {
      expect(onFailure).toHaveBeenCalledWith('The command palette could not load; try again.')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
