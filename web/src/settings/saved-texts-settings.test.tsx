import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { bodiesTo, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { loadSettingsCode, renderSettings } from '@/test/settings-app.tsx'

await loadSettingsCode()

afterEach(() => {
  vi.unstubAllGlobals()
})

const PATH = '/api/v1/mail/saved-texts'

async function open(): Promise<{ fetchMock: ReturnType<typeof stubMailApi>; section: HTMLElement }> {
  const fetchMock = stubMailApi({
    accounts: [WORK],
    folders: {},
    messages: {},
    views: {},
    savedTexts: [{ id: 1, name: 'Thanks', html: '<p>Many <strong>thanks</strong></p>', text: 'Many thanks' }],
  })
  renderSettings('/settings/writing')
  const section = await screen.findByRole('region', { name: 'Saved texts' })
  await within(section).findByRole('listitem')
  return { fetchMock, section }
}

it('a text is written in rich text, one name each', async () => {
  const user = userEvent.setup()
  const { fetchMock, section } = await open()
  await user.click(within(section).getByRole('button', { name: 'New saved text' }))
  expect(within(section).getByRole('textbox', { name: 'Name' })).toHaveFocus()
  await user.click(await within(section).findByRole('textbox', { name: 'Text' }))
  await user.keyboard('See you')
  expect(within(section).queryByRole('button', { name: 'Add an image' })).not.toBeInTheDocument()
  await user.click(within(section).getByRole('button', { name: 'Save text' }))
  expect(within(section).getByRole('alert')).toHaveTextContent('Give the text a name.')
  const name = within(section).getByRole('textbox', { name: 'Name' })
  await user.type(name, 'thanks')
  await user.click(within(section).getByRole('button', { name: 'Save text' }))
  expect(await within(section).findByRole('alert')).toHaveTextContent('already have a saved text with this name')
  await user.clear(name)
  await user.type(name, 'Bye')
  await user.click(within(section).getByRole('button', { name: 'Save text' }))
  await waitFor(() => {
    expect(within(section).getByRole('status')).toHaveTextContent('Text saved.')
  })
  expect(bodiesTo(fetchMock, PATH).findLast((sent) => sent !== null)).toEqual({ name: 'Bye', html: '<p style="margin: 0px;">See you</p>' })
  expect(within(section).getAllByRole('listitem').map((each) => each.textContent)).toEqual([expect.stringContaining('ByeSee you'), expect.stringContaining('Thanks')])
})

it('a text is changed, and removed once confirmed', async () => {
  const user = userEvent.setup()
  const { section } = await open()
  await user.click(within(section).getByRole('button', { name: 'Edit the saved text Thanks' }))
  await user.type(within(section).getByRole('textbox', { name: 'Name' }), ' a lot')
  await user.click(within(section).getByRole('button', { name: 'Save text' }))
  await user.click(await within(section).findByRole('button', { name: 'Remove the saved text Thanks a lot' }))
  expect(within(section).getByText('Remove the saved text Thanks a lot?')).toBeInTheDocument()
  await user.click(within(section).getByRole('button', { name: 'Remove' }))
  await waitFor(() => {
    expect(within(section).getByRole('status')).toHaveTextContent('Saved text removed.')
  })
  expect(within(section).queryByRole('listitem')).not.toBeInTheDocument()
  await waitFor(() => {
    expect(within(section).getByRole('button', { name: 'New saved text' })).toHaveFocus()
  })
})
