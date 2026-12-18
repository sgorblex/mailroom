import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { QUICK_ACTIONS } from '@/api/auth.ts'

import { QuickActionList } from './quick-action-list.tsx'

/** Lays the list's items out 40 px tall each, from the top, as jsdom does not. */
function layOut(list: HTMLElement): void {
  for (const item of within(list).getAllByRole('listitem')) {
    vi.spyOn(item, 'getBoundingClientRect').mockImplementation(() => {
      const at = [...(item.parentElement?.children ?? [])].indexOf(item)
      return { top: at * 40, height: 40, bottom: at * 40 + 40, left: 0, right: 300, width: 300, x: 0, y: at * 40, toJSON: () => ({}) }
    })
  }
}

function renderList(onChange = vi.fn()): { list: HTMLElement; onChange: ReturnType<typeof vi.fn> } {
  render(
    <>
      <h2 id="title">Quick actions</h2>
      <QuickActionList order={QUICK_ACTIONS} onChange={onChange} labelledBy="title" />
    </>,
  )
  const list = screen.getByRole('list', { name: 'Quick actions' })
  layOut(list)
  return { list, onChange }
}

const names = (list: HTMLElement): string[] =>
  within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent.replace(/^\d+\./, ''))

describe('the quick actions list', () => {
  it('moves an action where its handle is dragged, showing it on the way and saving once at the end', () => {
    const { list, onChange } = renderList()
    const handle = within(list).getAllByRole('listitem')[0]?.querySelector('[title="Drag to move"]')
    expect(handle).not.toBeNull()
    if (handle === null || handle === undefined) {
      return
    }
    // jsdom has no pointer capture.
    Object.assign(handle, { setPointerCapture: vi.fn() })

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 20 })
    // Past the middle of the second and third items.
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 105 })
    expect(names(list).slice(0, 3)).toEqual(['Archive', 'Move to Trash', 'Unsubscribe from a mailing list'])
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 105 })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(['archive', 'trash', 'unsubscribe', ...QUICK_ACTIONS.slice(3)])
  })

  it('saves nothing for a drag that ends where it began, and hides the handle from screen readers', () => {
    const { list, onChange } = renderList()
    const handle = within(list).getAllByRole('listitem')[1]?.querySelector('[title="Drag to move"]')
    if (handle === null || handle === undefined) {
      throw new Error('no handle')
    }
    Object.assign(handle, { setPointerCapture: vi.fn() })
    expect(handle).toHaveAttribute('aria-hidden', 'true')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 60 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 62 })
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 62 })
    expect(onChange).not.toHaveBeenCalled()
  })
})
