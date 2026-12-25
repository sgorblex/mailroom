import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type FakeMailState, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const item = messageItem(WORK, 'INBOX', 1, { subject: 'Contract' })
const sender = messageView(item).from?.address ?? ''

function state(to = sender, folder = 'INBOX'): FakeMailState {
  return {
    accounts: [WORK],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 1 },
        { path: 'Junk', role: 'junk', unread: 0, total: 0 },
      ],
    },
    messages: { '1/INBOX': [item] },
    views: { [item.ref]: messageView(item, { folder, receipt: { to, answers_as: 'me@example.org' } }) },
  }
}

async function open(fake: FakeMailState): Promise<void> {
  stubMailApi(fake)
  renderMailApp(`/mail?message=${item.ref}`)
  await screen.findByRole('heading', { name: 'Contract' })
}

const question = (): Promise<HTMLElement> => screen.findByRole('region', { name: 'Read receipt' })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a message asking for a read receipt', () => {
  it('sends nothing until Send is pressed, then says it went', async () => {
    const fake = state()
    await open(fake)
    const asked = await question()
    expect(within(asked).getByText(`It would go to ${sender}, from me@example.org.`)).toBeInTheDocument()
    expect(fake.receiptsAnswered).toBeUndefined()

    await userEvent.click(within(asked).getByRole('button', { name: 'Send receipt' }))
    const said = await screen.findByText('Read receipt sent.')
    expect(said).toHaveFocus()
    expect(fake.receiptsAnswered).toEqual([{ ref: item.ref, sent: true }])
    expect(screen.queryByRole('region', { name: 'Read receipt' })).not.toBeInTheDocument()
  })

  it('is told no without a mail', async () => {
    const fake = state()
    await open(fake)
    await userEvent.click(within(await question()).getByRole('button', { name: "Don't send" }))
    expect(await screen.findByText('No read receipt sent.')).toBeInTheDocument()
    expect(fake.receiptsAnswered).toEqual([{ ref: item.ref, sent: false }])
  })

  it('warns when the receipt would go to another address than the sender', async () => {
    await open(state('tracker@example.net'))
    expect(within(await question()).getByText(/tracker@example\.net, which is not the sender's address/)).toBeInTheDocument()
  })

  it('keeps asking when the receipt was not sent', async () => {
    const fake: FakeMailState = { ...state(), sendOutcome: { state: 'failed', code: null } }
    await open(fake)
    const asked = await question()
    await userEvent.click(within(asked).getByRole('button', { name: 'Send receipt' }))
    expect(await within(asked).findByRole('alert')).toHaveTextContent('The read receipt was not sent.')
    expect(within(asked).getByRole('button', { name: 'Send receipt' })).toBeInTheDocument()
  })

  it('does not say that nothing went when the answer to Send was lost', async () => {
    const fake = state()
    await open(fake)
    const asked = await question()
    const answer = globalThis.fetch
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : answer(input, init),
    )
    await userEvent.click(within(asked).getByRole('button', { name: 'Send receipt' }))
    expect(await within(asked).findByRole('alert')).toHaveTextContent(/^Can't confirm that the read receipt was sent/)
  })

  it('asks nothing in Junk', async () => {
    await open(state(sender, 'Junk'))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Read receipt' })).not.toBeInTheDocument()
    })
  })

  it("asks nothing on the user's own mail, in Sent", async () => {
    const fake = state(sender, 'Sent')
    fake.folders[WORK]?.push({ path: 'Sent', role: 'sent', unread: 0, total: 1 })
    await open(fake)
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Read receipt' })).not.toBeInTheDocument()
    })
  })

  it('asks nothing on an account that sends nothing', async () => {
    await open({ ...state(), sendModes: { [WORK]: 'off' } })
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Read receipt' })).not.toBeInTheDocument()
    })
  })
})
