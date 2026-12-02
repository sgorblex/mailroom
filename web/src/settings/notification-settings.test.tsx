import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { FakeNotification, stubNotification, stubRefusingNotification } from '@/test/fake-notification.ts'
import { bodiesTo, HOME, indexFolder, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { NotificationSettings } from './notification-settings.tsx'

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: 'UTC', mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {},
    messages: {},
    views: {},
    index: {
      [WORK]: {
        folders: [
          indexFolder('INBOX', { role: 'inbox', enabled: true, state: 'ready' }),
          indexFolder('Archive', { role: 'archive', enabled: true, state: 'ready' }),
          indexFolder('Junk', { role: 'junk' }),
          // A server's own \All folder, a virtual one: its new mail is its own.
          indexFolder('All', { role: 'all', enabled: true, state: 'ready' }),
        ],
      },
      [HOME]: {
        gmail: true,
        folders: [
          indexFolder('INBOX', { role: 'inbox', indexed_as: 'label', enabled: true }),
          indexFolder('[Gmail]/All Mail', { role: 'all', enabled: true, state: 'ready' }),
          indexFolder('Work', { indexed_as: 'label', enabled: true }),
          indexFolder('[Gmail]/Spam', { role: 'junk', indexed_as: 'live' }),
        ],
      },
    },
    ...fields,
  }
}

const PICKER = 'Account for folders that notify'

/** Opens the row of the folders that notify, while it is folded. */
async function openFolders(): Promise<void> {
  const row = await screen.findByRole('region', { name: 'Folders that notify' })
  const [fold] = within(row).queryAllByRole('button', { expanded: false })
  if (fold !== undefined) {
    await userEvent.click(fold)
  }
}

/** The account's folders, shown: the row opened and the account picked. */
async function folderList(name: string): Promise<HTMLElement> {
  await openFolders()
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: PICKER }), name)
  return screen.findByRole('listbox', { name: `Folders of ${name} that notify` })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NotificationSettings', () => {
  it('asks for the permission only from its button', async () => {
    stubNotification('default', 'granted')
    stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)

    const allow = await screen.findByRole('button', { name: 'Allow desktop notifications' })
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    await userEvent.click(allow)
    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce()
    expect(await screen.findByText("This browser shows Mailroom's notifications.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow desktop notifications' })).not.toBeInTheDocument()
  })

  it.each([
    ['denied', "This browser blocks Mailroom's notifications: allow them in its settings for this site."],
    ['granted', "This browser shows Mailroom's notifications."],
  ] as const)('says when the browser has %s them', async (permission, text) => {
    stubNotification(permission)
    stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  it('says when the browser cannot show them', async () => {
    stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)
    expect(await screen.findByText('This browser cannot show notifications.')).toBeInTheDocument()
  })

  it('says the browser cannot show them when it refuses to construct one', async () => {
    stubRefusingNotification('default')
    stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)
    expect(await screen.findByText('This browser cannot show notifications.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow desktop notifications' })).not.toBeInTheDocument()
  })

  it("offers each account's indexed folders, INBOX checked until the user chooses", async () => {
    stubNotification('granted')
    stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)

    const work = await folderList('work')
    expect(within(work).getAllByRole('option').map((option) => option.textContent)).toEqual(['INBOX', 'Archive', 'All'])
    expect(within(work).getByRole('option', { name: 'INBOX' })).toHaveAttribute('aria-selected', 'true')
    expect(within(work).getByRole('option', { name: 'Archive' })).toHaveAttribute('aria-selected', 'false')
    // On Gmail only INBOX's new mail is told apart, read from All Mail.
    const home = await folderList('home')
    expect(within(home).getAllByRole('option').map((option) => option.textContent)).toEqual(['INBOX'])
  })

  it('folds the folders behind how many notify, INBOX by default, one account at a time', async () => {
    stubNotification('granted')
    stubMailApi(
      state({
        notifications: { [WORK]: ['INBOX', 'Archive', 'All'] },
      }),
    )
    renderSignedIn(<NotificationSettings />, ALICE)

    const row = await screen.findByRole('region', { name: 'Folders that notify' })
    expect(within(row).getByText('Default: INBOX')).toBeInTheDocument()
    // Work's three and home's INBOX, each named once.
    const fold = await within(row).findByRole('button', { name: '4 folders, change' })
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(within(row).getByText('INBOX, Archive, All')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'work' })).not.toBeInTheDocument()

    await userEvent.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    const work = await screen.findByRole('region', { name: 'work' })
    expect(await within(work).findByText('Notifying: 3 of 3 folders: INBOX, Archive, All')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'home' })).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByRole('combobox', { name: PICKER }), 'home')
    const home = await screen.findByRole('region', { name: 'home' })
    expect(await within(home).findByText('Notifying: 1 of 1 folders: INBOX')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'work' })).not.toBeInTheDocument()
  })

  it("names a folder under Gmail's system container without it, saving its path", async () => {
    stubNotification('granted')
    const listed = state()
    const home = listed.index?.[HOME]
    home?.folders.push(indexFolder('[Gmail]/Trash', { role: 'trash', enabled: true, state: 'ready' }))
    const fetchMock = stubMailApi(listed)
    renderSignedIn(<NotificationSettings />, ALICE)

    const list = await folderList('home')
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['INBOX', 'Trash'])
    await userEvent.click(within(list).getByRole('option', { name: 'Trash' }))
    expect(bodiesTo(fetchMock, `/api/v1/mail/notifications/accounts/${String(HOME)}`)).toEqual([{ folders: ['INBOX', '[Gmail]/Trash'] }])
  })

  it("saves an account's folders all at once", async () => {
    stubNotification('granted')
    const fetchMock = stubMailApi(state())
    renderSignedIn(<NotificationSettings />, ALICE)

    const work = await folderList('work')
    await userEvent.click(within(work).getByRole('option', { name: 'Archive' }))
    expect(await within(work).findByRole('option', { name: 'Archive' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(within(work).getByRole('option', { name: 'INBOX' }))
    expect(await within(work).findByRole('option', { name: 'INBOX' })).toHaveAttribute('aria-selected', 'false')
    expect(bodiesTo(fetchMock, `/api/v1/mail/notifications/accounts/${String(WORK)}`)).toEqual([
      { folders: ['INBOX', 'Archive'] },
      { folders: ['Archive'] },
    ])
  })
})
