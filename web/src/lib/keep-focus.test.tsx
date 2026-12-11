import { useState, type ReactElement } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { useKeptFocus } from './keep-focus.ts'

function List({ names }: { names: string[] }): ReactElement {
  useKeptFocus()
  const [left, setLeft] = useState(names)
  return (
    <main>
      <ul>
        {left.map((name) => (
          <li key={name}>
            <span>{name}</span>
            <button type="button" onClick={() => { setLeft(left.filter((each) => each !== name)) }}>
              Remove {name}
            </button>
          </li>
        ))}
      </ul>
      <button type="button">Add</button>
    </main>
  )
}

const settled = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

describe('useKeptFocus', () => {
  it('gives the focus of what went to the control after it, else the one before, else the closest', async () => {
    render(<List names={['a', 'b', 'c']} />)
    const press = async (name: string): Promise<void> => {
      screen.getByRole('button', { name }).focus()
      await userEvent.keyboard('{Enter}')
      await settled()
    }
    await press('Remove b')
    expect(screen.getByRole('button', { name: 'Remove c' })).toHaveFocus()
    await press('Remove c')
    expect(screen.getByRole('button', { name: 'Remove a' })).toHaveFocus()
    await press('Remove a')
    expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus()
  })

  it('leaves focus alone after a pointer', async () => {
    render(<List names={['a', 'b']} />)
    await userEvent.click(screen.getByRole('button', { name: 'Remove a' }))
    await settled()
    expect(document.body).toHaveFocus()
  })

  it('leaves focus where the page has put it meanwhile', async () => {
    render(<List names={['a', 'b']} />)
    screen.getByRole('button', { name: 'Remove a' }).focus()
    await userEvent.keyboard('{Enter}')
    screen.getByRole('button', { name: 'Add' }).focus()
    await settled()
    expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus()
  })

  it('goes to the same control of the next row, not to its first', async () => {
    function Rows(): ReactElement {
      useKeptFocus()
      const [rows, setRows] = useState(['a', 'b'])
      return (
        <ul>
          {rows.map((row) => (
            <li key={row}>
              <input type="checkbox" aria-label={`Select ${row}`} />
              <a href={`#${row}`} onKeyDown={() => { setRows(rows.filter((each) => each !== row)) }}>
                {row}
              </a>
            </li>
          ))}
        </ul>
      )
    }
    render(<Rows />)
    screen.getByRole('link', { name: 'a' }).focus()
    await userEvent.keyboard('e')
    await settled()
    expect(screen.getByRole('link', { name: 'b' })).toHaveFocus()
  })

  it('goes to the same control of what replaces it, not to the last', async () => {
    function Search(): ReactElement {
      useKeptFocus()
      const [query, setQuery] = useState(0)
      return (
        <div>
          <form key={query}>
            <input type="search" aria-label="Search" onKeyDown={(event) => { if (event.key === 'Enter') setQuery(query + 1) }} />
            <button type="button">Clear</button>
          </form>
        </div>
      )
    }
    render(<Search />)
    const box = screen.getByRole('searchbox')
    box.focus()
    await userEvent.keyboard('{Enter}')
    await settled()
    expect(box).not.toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('leaves a new page to start from its top', async () => {
    function Pages(): ReactElement {
      useKeptFocus()
      const [page, setPage] = useState(1)
      return (
        <div>
          <main key={page}>
            <button type="button" onClick={() => { setPage(2) }}>
              Page {page}
            </button>
          </main>
          <a href="#tab">Tab</a>
        </div>
      )
    }
    render(<Pages />)
    screen.getByRole('button', { name: 'Page 1' }).focus()
    await userEvent.keyboard('{Enter}')
    await settled()
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })
})
