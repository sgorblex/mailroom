import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSignedIn } from '@/test/signed-in.tsx'

import { ImageProxyForm } from './image-proxy-form.tsx'

const PATH = '/api/v1/auth/me/image-proxy'
const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function stubApi(status: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"Server error"}', { status }))
    }
    const { image_proxy } = JSON.parse(init?.body as string) as { image_proxy: boolean }
    return Promise.resolve(new Response(JSON.stringify({ ...ALICE, image_proxy }), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ImageProxyForm', () => {
  it('starts from the saved choice and saves the one picked', async () => {
    const fetchMock = stubApi(200)
    renderSignedIn(<ImageProxyForm />, ALICE)
    const box = screen.getByRole('checkbox', { name: 'Load remote images through Mailroom' })
    expect(box).toBeChecked()
    expect(box).toHaveAccessibleDescription(/never see your address/)

    await userEvent.click(box)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(fetchMock).toHaveBeenCalledWith(PATH, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ image_proxy: false }) }))
  })

  it('starts unticked when the proxy is off', () => {
    stubApi(200)
    renderSignedIn(<ImageProxyForm />, { ...ALICE, image_proxy: false })
    expect(screen.getByRole('checkbox', { name: 'Load remote images through Mailroom' })).not.toBeChecked()
  })

  it('shows its default', () => {
    stubApi(200)
    renderSignedIn(<ImageProxyForm />, { ...ALICE, image_proxy: false })
    expect(screen.getByRole('checkbox', { name: 'Load remote images through Mailroom' })).toHaveAccessibleDescription(/Default: on$/)
  })

  it('says when the choice could not be saved', async () => {
    stubApi(500)
    renderSignedIn(<ImageProxyForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
