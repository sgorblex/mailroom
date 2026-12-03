import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSignedIn } from '@/test/signed-in.tsx'

import { LimitsForm } from './limits-form.tsx'

const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const DEFAULTS = { send_per_hour: 20, max_recipients: 10, body_chars: 6000, attachment_max_mb: 10, move_max_mb: 25 }

function stubApi(
  put: (body: Record<string, number>) => Response,
  limits: Record<string, number> = DEFAULTS,
  defaults: Response = new Response(JSON.stringify(DEFAULTS), { status: 200 }),
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/v1/me/limits/defaults') {
      return Promise.resolve(defaults)
    }
    expect(path).toBe('/api/v1/me/limits')
    if (init?.method === 'PUT') {
      return Promise.resolve(put(JSON.parse(init.body as string) as Record<string, number>))
    }
    return Promise.resolve(new Response(JSON.stringify(limits), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function setField(label: string, value: string): Promise<void> {
  const field = await screen.findByLabelText(label)
  await userEvent.clear(field)
  await userEvent.type(field, value)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LimitsForm', () => {
  it('shows the limits and saves a change', async () => {
    const fetchMock = stubApi((body) => new Response(JSON.stringify(body), { status: 200 }))
    renderSignedIn(<LimitsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(await screen.findByLabelText('Messages per hour')).toHaveValue(20)
    expect(screen.getByLabelText('Attachments per message (MB)')).toHaveValue(10)
    await setField('Attachments per message (MB)', '25')
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Limits saved.')
    const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    expect(JSON.parse((put?.[1] as RequestInit).body as string)).toEqual({ ...DEFAULTS, attachment_max_mb: 25 })
  })

  it("shows each limit's default, from the API", async () => {
    stubApi((body) => new Response(JSON.stringify(body), { status: 200 }), { ...DEFAULTS, send_per_hour: 5, move_max_mb: 40 })
    renderSignedIn(<LimitsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))

    const perHour = await screen.findByLabelText('Messages per hour')
    expect(perHour).toHaveValue(5)
    expect(perHour).toHaveAccessibleDescription('Sent messages in any hour, across your accounts. Default: 20')
    expect(screen.getByLabelText('A message moved to another account (MB)')).toHaveAccessibleDescription(/Default: 25$/)
    expect(screen.getByLabelText("Characters of a message's text read at a time")).toHaveAccessibleDescription(/Default: 6,000$/)
  })

  it('shows the limits without defaults from an API that has none', async () => {
    stubApi((body) => new Response(JSON.stringify(body), { status: 200 }), DEFAULTS, new Response('{}', { status: 404 }))
    renderSignedIn(<LimitsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(await screen.findByLabelText('Messages per hour')).toHaveAccessibleDescription('Sent messages in any hour, across your accounts.')
    expect(screen.queryByText(/^Default:/)).not.toBeInTheDocument()
  })

  it('changes the size of a message moved to another account, up to 50 MB', async () => {
    const fetchMock = stubApi((body) => new Response(JSON.stringify(body), { status: 200 }))
    renderSignedIn(<LimitsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))

    const field = await screen.findByLabelText('A message moved to another account (MB)')
    expect(field).toHaveValue(25)
    expect(field).toHaveAttribute('max', '50')
    await setField('A message moved to another account (MB)', '40')
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Limits saved.')
    const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    expect(JSON.parse((put?.[1] as RequestInit).body as string)).toEqual({ ...DEFAULTS, move_max_mb: 40 })
  })

  it('marks the field a refusal is about', async () => {
    stubApi(
      () =>
        new Response(
          JSON.stringify({
            detail: {
              code: 'invalid_limits',
              message: 'body_chars: Input should be greater than or equal to 500',
              issues: [{ path: ['body_chars'], message: 'Input should be greater than or equal to 500' }],
            },
          }),
          { status: 400 },
        ),
    )
    renderSignedIn(<LimitsForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))

    await setField("Characters of a message's text read at a time", '600')
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('body_chars')
    expect(screen.getByLabelText("Characters of a message's text read at a time")).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByLabelText('Messages per hour')).toHaveAttribute('aria-invalid', 'false')
  })
})
