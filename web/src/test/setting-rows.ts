import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/** Opens what the settings row titled `title` folds (its button with `aria-expanded`). */
export async function openRow(title: string | RegExp): Promise<void> {
  // A category's code may be loading still.
  const row = await screen.findByRole('region', { name: title }, { timeout: 10_000 })
  const [button] = within(row).getAllByRole('button', { expanded: false })
  if (button === undefined) {
    throw new Error('The row has nothing folded.')
  }
  await userEvent.click(button)
}
