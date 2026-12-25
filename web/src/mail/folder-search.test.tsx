import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'

import { folderOption, matchesFolder } from './folder-options.ts'
import { FolderSearch } from './folder-search.tsx'

const OPTIONS = [
  folderOption('INBOX', '/', 'Inbox'),
  folderOption('Clients', '/', null),
  folderOption('Clients/Acme', '/', null),
  folderOption('Clients/Globex', '/', null),
  folderOption('[Gmail]/Trash', '/', 'Trash', ['[Gmail]']),
]

describe('folderOption', () => {
  it('names a folder by its last level, under the levels above it, a system container left out', () => {
    expect(folderOption('Clients/Acme', '/', null)).toEqual({ id: 'Clients/Acme', label: 'Acme', title: 'Clients/Acme', within: 'Clients' })
    expect(folderOption('[Gmail]/Drafts', '/', null, ['[Gmail]'])).toEqual({ id: '[Gmail]/Drafts', label: 'Drafts', title: '[Gmail]/Drafts' })
    expect(folderOption('INBOX', null, 'Inbox')).toEqual({ id: 'INBOX', label: 'Inbox', title: 'INBOX' })
  })

  it('matches every word, by name, the levels above or the path, case left aside', () => {
    const acme = folderOption('Clients/Acme', '/', null)
    expect(matchesFolder(acme, 'acme')).toBe(true)
    expect(matchesFolder(acme, 'CLI ac')).toBe(true)
    expect(matchesFolder(acme, 'globex')).toBe(false)
    expect(matchesFolder(acme, '  ')).toBe(true)
  })
})

describe('FolderSearch', () => {
  it('narrows the list as the user types, the keys moving the highlight and Enter choosing it', async () => {
    const onChoose = vi.fn()
    render(<FolderSearch label="Move to" options={OPTIONS} onChoose={onChoose} />)
    const box = screen.getByRole('combobox', { name: 'Search Move to' })
    expect(box).toHaveFocus()
    const list = screen.getByRole('listbox', { name: 'Move to' })
    expect(within(list).getAllByRole('option')).toHaveLength(5)
    await expectNoAxeViolations()

    await userEvent.type(box, 'cli')
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['Clients', 'AcmeClients', 'GlobexClients'])
    expect(screen.getByRole('status')).toHaveTextContent('3 folders')
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(box).toHaveAttribute('aria-activedescendant', within(list).getByRole('option', { name: /Globex/ }).id)
    await userEvent.keyboard('{Enter}')
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'Clients/Globex' }))
  })

  it('says when nothing matches, and Escape empties the search first', async () => {
    render(<FolderSearch label="Move to" options={OPTIONS} onChoose={vi.fn()} />)
    const box = screen.getByRole('combobox', { name: 'Search Move to' })
    await userEvent.type(box, 'zzz')
    expect(screen.getByText('No folder matches.')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(screen.getAllByRole('option')).toHaveLength(5)
  })

  it('picks several: each choice toggles its option, the list staying', async () => {
    const onChoose = vi.fn()
    render(<FolderSearch label="Folders that notify" options={OPTIONS} checked={new Set(['INBOX'])} onChoose={onChoose} />)
    const list = screen.getByRole('listbox', { name: 'Folders that notify' })
    expect(list).toHaveAttribute('aria-multiselectable', 'true')
    expect(within(list).getByRole('option', { name: 'Inbox' })).toHaveAttribute('aria-selected', 'true')
    expect(within(list).getByRole('option', { name: 'Clients' })).toHaveAttribute('aria-selected', 'false')
    await userEvent.click(within(list).getByRole('option', { name: 'Clients' }))
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'Clients' }))
  })

  it('highlights the initial option', () => {
    render(<FolderSearch label="Move to" options={OPTIONS} initial="Clients/Acme" onChoose={vi.fn()} />)
    expect(screen.getByRole('option', { name: /Acme/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the highlight on its option when others are listed above it', async () => {
    const onChoose = vi.fn()
    const later = [folderOption('Clients/Early', '/', null), ...OPTIONS]
    const { rerender } = render(<FolderSearch label="Move to" options={OPTIONS} onChoose={onChoose} />)
    await userEvent.keyboard('{ArrowDown}')
    rerender(<FolderSearch label="Move to" options={later} onChoose={onChoose} />)
    await userEvent.keyboard('{Enter}')
    expect(onChoose).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'Clients' }))
    // A search's first match too.
    rerender(<FolderSearch label="Move to" options={OPTIONS} onChoose={onChoose} />)
    await userEvent.keyboard('acme')
    rerender(<FolderSearch label="Move to" options={[folderOption('Old/Acme', '/', null), ...OPTIONS]} onChoose={onChoose} />)
    await userEvent.keyboard('{Enter}')
    expect(onChoose).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'Clients/Acme' }))
  })

  it('highlights the initial option once it is listed, until the user moves', () => {
    const { rerender } = render(<FolderSearch label="Move to" options={OPTIONS.slice(0, 1)} initial="Clients/Acme" onChoose={vi.fn()} />)
    rerender(<FolderSearch label="Move to" options={OPTIONS} initial="Clients/Acme" onChoose={vi.fn()} />)
    expect(screen.getByRole('option', { name: /Acme/ })).toHaveAttribute('aria-selected', 'true')
  })
})
