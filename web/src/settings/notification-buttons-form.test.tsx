import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSignedIn } from '@/test/signed-in.tsx'

import { NotificationButtonsForm } from './notification-buttons-form.tsx'

const PATH = '/api/v1/auth/me/notification-actions'
const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function stubApi(status: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"Server error"}', { status }))
    }
    const { notification_actions } = JSON.parse(init?.body as string) as { notification_actions: string[] }
    return Promise.resolve(new Response(JSON.stringify({ ...ALICE, notification_actions }), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NotificationButtonsForm', () => {
  it('starts from the saved buttons and saves the ones picked, in order', async () => {
    const fetchMock = stubApi(200)
    renderSignedIn(<NotificationButtonsForm />, ALICE)
    const first = screen.getByRole('combobox', { name: 'Button 1' })
    const second = screen.getByRole('combobox', { name: 'Button 2' })
    expect([first, second].map((each) => (each as HTMLSelectElement).value)).toEqual(['archive', 'read'])
    expect(first).toHaveAccessibleDescription(/Default: Archive, Mark read$/)

    await userEvent.selectOptions(first, 'Handled')
    await userEvent.selectOptions(second, 'Trash')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(fetchMock).toHaveBeenCalledWith(
      PATH,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ notification_actions: ['handled', 'trash'] }) }),
    )
  })

  it('offers an action in one slot only, and none at all', async () => {
    const fetchMock = stubApi(200)
    renderSignedIn(<NotificationButtonsForm />, { ...ALICE, notification_actions: ['star'] })
    const first = screen.getByRole('combobox', { name: 'Button 1' })
    const second = screen.getByRole('combobox', { name: 'Button 2' })
    expect(second).toHaveValue('')
    expect(within(second).queryByRole('option', { name: 'Star' })).toBeNull()

    await userEvent.selectOptions(first, 'None')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('status')
    expect(fetchMock).toHaveBeenCalledWith(PATH, expect.objectContaining({ body: JSON.stringify({ notification_actions: [] }) }))
  })

  it('says when the buttons could not be saved', async () => {
    stubApi(500)
    renderSignedIn(<NotificationButtonsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
