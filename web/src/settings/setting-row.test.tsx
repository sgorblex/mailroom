import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { EditorRow, SettingRow } from './setting-row.tsx'

describe('A setting row', () => {
  it('names its region by its title, the text first and the control after it', () => {
    render(<SettingRow titleId="t" title="Run filters" description={<p>Default: off</p>} control={<button type="button">Turn on</button>} />)
    const row = screen.getByRole('region', { name: 'Run filters' })
    const text = within(row).getByText('Default: off')
    const control = within(row).getByRole('button', { name: 'Turn on' })
    expect(text.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('puts the control below the text on a phone and at its right from a tablet on', () => {
    // jsdom lays nothing out: the classes are the rule (the browser check measures it).
    render(<SettingRow titleId="t" title="Theme" control={<button type="button">Dark</button>} />)
    const line = screen.getByRole('button', { name: 'Dark' }).closest('[data-slot="setting-control"]')?.parentElement
    expect(line).toHaveClass('flex-col', 'md:flex-row')
  })

  it('leaves out a control that is not there', () => {
    render(<SettingRow titleId="t" title="Linked sign-ins" control={false} />)
    expect(screen.getByRole('region', { name: 'Linked sign-ins' }).querySelector('[data-slot="setting-control"]')).toBeNull()
  })
})

describe('An editor row', () => {
  it('opens its editor below it, keeps it while folded, and drops it once closed', async () => {
    render(
      <EditorRow titleId="t" title="Password" open="Change">
        {(close) => (
          <form aria-label="New password">
            <input aria-label="Secret" />
            <button type="button" onClick={close}>
              Cancel
            </button>
          </form>
        )}
      </EditorRow>,
    )
    const change = screen.getByRole('button', { name: 'Change' })
    expect(change).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(change.getAttribute('aria-controls') ?? '')).toBeEmptyDOMElement()

    await userEvent.click(change)
    expect(change).toHaveAttribute('aria-expanded', 'true')
    await userEvent.type(screen.getByLabelText('Secret'), 'typed')
    await userEvent.click(change)
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
    await userEvent.click(change)
    expect(screen.getByLabelText('Secret')).toHaveValue('typed')

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(change).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(change.getAttribute('aria-controls') ?? '')).toBeEmptyDOMElement()
  })
})
