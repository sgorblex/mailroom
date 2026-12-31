import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { bodiesTo, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { openRow } from '@/test/setting-rows.ts'
import { renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'

await loadSettingsCode()

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

/** The account's page, its vacation reply's row opened. */
async function openVacation(): Promise<HTMLElement> {
  renderSettings(`/settings/accounts/${String(WORK)}`, { user: ALICE })
  await openRow('Vacation reply')
  return screen.getByRole('region', { name: 'Vacation reply' })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function stub(vacationIndexed = true): ReturnType<typeof stubMailApi> {
  return stubMailApi({
    vacationIndexed,
    accounts: [WORK],
    folders: {},
    messages: {},
    views: {},
    identities: {
      [WORK]: [
        { address: 'me@work.example', name: 'Me', default: true },
        { address: 'Alias@work.example', name: null },
      ],
    },
  })
}

describe("An account's vacation reply", () => {
  it('switches an account\'s reply on with its days, identity and rich text', async () => {
    const user = userEvent.setup()
    const fetchMock = stub()
    const work = await openVacation()
    const body = await within(work).findByRole('textbox', { name: 'Reply' })
    expect(within(work).getByRole('checkbox', { name: 'Reply automatically' })).toHaveAccessibleDescription('Default: off')
    expect(within(work).getByText('Off')).toBeInTheDocument()
    // Its account's page: no account to pick.
    expect(screen.queryByRole('combobox', { name: /^Account for/ })).not.toBeInTheDocument()
    await user.click(within(work).getByRole('checkbox', { name: 'Reply automatically' }))
    await user.type(within(work).getByLabelText('Last day'), '2026-12-31')
    await user.selectOptions(within(work).getByRole('combobox', { name: 'Reply from' }), 'Alias@work.example')
    await user.type(within(work).getByRole('textbox', { name: 'Subject' }), 'Away')
    await user.click(body)
    await user.keyboard('Back in January')
    await user.click(within(work).getByRole('button', { name: 'Save vacation reply' }))

    expect(await within(work).findByRole('status')).toHaveTextContent('Saved. Replying now.')
    // The row says so too.
    expect(within(work).getByText('On until Dec 31, 2026')).toBeInTheDocument()
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `/api/v1/accounts/${String(WORK)}/vacation`).filter((sent) => sent !== null)).toEqual([
        {
          enabled: true,
          starts_on: null,
          ends_on: '2026-12-31',
          subject: 'Away',
          html: '<p style="margin: 0px;">Back in January</p>',
          identity: 'alias@work.example',
        },
      ])
    })
  })

  it('says it is not replying while INBOX is off the mail index', async () => {
    const user = userEvent.setup()
    stub(false)
    const work = await openVacation()
    const body = await within(work).findByRole('textbox', { name: 'Reply' })
    await user.click(within(work).getByRole('checkbox', { name: 'Reply automatically' }))
    await user.type(within(work).getByRole('textbox', { name: 'Subject' }), 'Away')
    await user.click(body)
    await user.keyboard('Back soon')
    await user.click(within(work).getByRole('button', { name: 'Save vacation reply' }))

    expect(await within(work).findByRole('status')).toHaveTextContent('not replying yet')
    expect(within(work).getByText(/turn the index on for INBOX/)).toBeInTheDocument()
  })

  it('refuses a reply switched on without a subject or a text, or with its days reversed', async () => {
    const user = userEvent.setup()
    const fetchMock = stub()
    const work = await openVacation()
    await within(work).findByRole('textbox', { name: 'Reply' })
    await user.click(within(work).getByRole('checkbox', { name: 'Reply automatically' }))
    await user.click(within(work).getByRole('button', { name: 'Save vacation reply' }))
    expect(await within(work).findByRole('alert')).toHaveTextContent('A vacation reply needs a subject and a text.')

    await user.click(within(work).getByRole('checkbox', { name: 'Reply automatically' }))
    await user.type(within(work).getByLabelText('First day'), '2026-12-10')
    await user.type(within(work).getByLabelText('Last day'), '2026-12-01')
    await user.click(within(work).getByRole('button', { name: 'Save vacation reply' }))
    expect(await within(work).findByRole('alert')).toHaveTextContent('The last day comes before the first.')
    expect(bodiesTo(fetchMock, `/api/v1/accounts/${String(WORK)}/vacation`).filter((sent) => sent !== null)).toEqual([])
  })
})
