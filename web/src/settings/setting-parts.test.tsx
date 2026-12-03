import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import type { Account } from '@/api/accounts.ts'

import { EachAccount } from './setting-parts.tsx'

function account(id: number, name: string): Account {
  return { id, display_name: name } as Account
}

const WORK = account(1, 'work')
const HOME = account(2, 'home')
const SIDE = account(3, 'side')

/** A section holding a field per account, as a signature or a vacation reply does. */
function Section({ accounts }: { accounts: readonly Account[] }): React.ReactElement {
  return (
    <EachAccount accounts={accounts} label="Account for signatures">
      {(each) => <input aria-label={`Text of ${each.display_name}`} />}
    </EachAccount>
  )
}

describe('EachAccount', () => {
  it('keeps the account shown, and what was typed for it, while the accounts are reordered or one is added', async () => {
    const { rerender } = render(<Section accounts={[WORK, HOME]} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Text of work' }), 'Best, Alice')

    rerender(<Section accounts={[HOME, WORK]} />)
    expect(screen.getByRole('textbox', { name: 'Text of work' })).toHaveValue('Best, Alice')
    expect(screen.getByRole('combobox', { name: 'Account for signatures' })).toHaveValue('1')

    rerender(<Section accounts={[SIDE, HOME, WORK]} />)
    expect(screen.getByRole('textbox', { name: 'Text of work' })).toHaveValue('Best, Alice')
    expect(screen.queryByRole('textbox', { name: 'Text of side' })).not.toBeInTheDocument()
  })

  it('keeps what was typed for an account while another is looked at', async () => {
    render(<Section accounts={[WORK, HOME]} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Text of work' }), 'Best, Alice')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Account for signatures' }), 'home')
    expect(screen.getByRole('textbox', { name: 'Text of home' })).toBeVisible()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Account for signatures' }), 'work')
    expect(screen.getByRole('textbox', { name: 'Text of work' })).toHaveValue('Best, Alice')
  })

  it('shows the first account once the one shown is removed', async () => {
    const { rerender } = render(<Section accounts={[WORK, HOME, SIDE]} />)
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Account for signatures' }), 'side')
    rerender(<Section accounts={[WORK, HOME]} />)
    expect(screen.getByRole('combobox', { name: 'Account for signatures' })).toHaveValue('1')
    expect(screen.getByRole('textbox', { name: 'Text of work' })).toBeVisible()
  })
})
