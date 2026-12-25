import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSignedIn } from '@/test/signed-in.tsx'

import { ImagesOnArrivalForm } from './images-on-arrival-form.tsx'

const PATH = '/api/v1/auth/me/images-on-arrival'
const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10, images_on_arrival: 'trusted' } as const

function stubApi(status: number): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"Server error"}', { status }))
    }
    return Promise.resolve(new Response(JSON.stringify({ ...ALICE, ...(JSON.parse(init?.body as string) as object) }), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ImagesOnArrivalForm', () => {
  it('starts from the saved choice and saves the one picked', async () => {
    const fetchMock = stubApi(200)
    renderSignedIn(<ImagesOnArrivalForm />, ALICE)
    expect(screen.getByRole('radio', { name: 'Senders whose images I always show' })).toBeChecked()
    const everyone = screen.getByRole('radio', { name: 'Everyone except spam' })
    expect(everyone).toHaveAccessibleDescription(/your address is in use/)

    await userEvent.click(everyone)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(fetchMock).toHaveBeenCalledWith(PATH, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ images_on_arrival: 'everyone' }) }))
  })

  it('cannot be changed while the image proxy is off, and says why', () => {
    stubApi(200)
    renderSignedIn(<ImagesOnArrivalForm />, { ...ALICE, image_proxy: false })
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText(/to use this/)).toBeInTheDocument()
  })

  it('says when the choice could not be saved', async () => {
    stubApi(500)
    renderSignedIn(<ImagesOnArrivalForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
