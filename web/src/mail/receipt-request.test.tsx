import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { MessageView } from '@/api/mail.ts'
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
    views: { [item.ref]: messageView(item, { folder, receipt: { to, answers_as: 'me@example.org', answer: null, answered_at: null } }) },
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
    expect(within(asked).getByText(`It tells ${sender} that you opened this message. It goes from me@example.org.`)).toBeInTheDocument()
    expect(fake.receiptsAnswered).toBeUndefined()

    await userEvent.click(within(asked).getByRole('button', { name: 'Send receipt' }))
    const said = await screen.findByText(`You sent a read receipt to ${sender}`, { exact: false })
    expect(said.closest('[tabindex="-1"]')).toHaveFocus()
    expect(fake.receiptsAnswered).toEqual([{ ref: item.ref, sent: true }])
    expect(screen.queryByRole('region', { name: 'Read receipt' })).not.toBeInTheDocument()
  })

  it('is told no without a mail', async () => {
    const fake = state()
    await open(fake)
    await userEvent.click(within(await question()).getByRole('button', { name: "Don't send" }))
    expect(await screen.findByText('You chose not to send a read receipt', { exact: false })).toBeInTheDocument()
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

  it.each([
    ['sent', '2026-12-20T09:00:00Z', `You sent a read receipt to ${sender} · Dec 20, `],
    ['declined', '2026-12-20T09:00:00Z', 'You chose not to send a read receipt · Dec 20, '],
    ['unknown', null, 'You already answered its request for a read receipt'],
  ] as const)('keeps saying what was answered: %s', async (answer, answeredAt, said) => {
    const fake = state()
    fake.views = {
      [item.ref]: messageView(item, {
        receipt: { to: sender, answers_as: 'me@example.org', answer, answered_at: answeredAt },
      }),
    }
    await open(fake)
    const line = await screen.findByText(/read receipt/)
    expect(line.textContent.startsWith(said)).toBe(true)
    expect(screen.queryByRole('button', { name: 'Send receipt' })).not.toBeInTheDocument()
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

describe("the user's own message that asked for read receipts", () => {
  const to = [{ name: 'Ana', address: 'Ana@example.org' }]
  const back = (address: string, fields: Partial<NonNullable<MessageView['receipts_back']>[number]> = {}) => ({
    address,
    asked: true,
    opened: true,
    received: '2026-12-20T09:00:00Z',
    ...fields,
  })
  const openWith = async (receipts: MessageView['receipts_back']): Promise<void> => {
    const fake = state()
    fake.views = { [item.ref]: messageView(item, { to, receipts_back: receipts }) }
    await open(fake)
  }

  it('says that it asked, until one comes back', async () => {
    await openWith([])
    expect(await screen.findByText('You asked for a read receipt')).toBeInTheDocument()
  })

  it('names who sent each, and that it is no proof of reading', async () => {
    await openWith([back('ana@example.org'), back('else@example.net', { asked: false, opened: false })])
    const receipts = await screen.findByRole('region', { name: 'Read receipts' })
    expect(receipts).toHaveTextContent(/Ana \(ana@example\.org\) sent a read receipt · Dec 20/)
    expect(receipts).toHaveTextContent(/else@example\.net sent a receipt: the message was deleted/)
    expect(receipts).toHaveTextContent('This message did not go to that address.')
    expect(receipts).toHaveTextContent('the message was opened, not that it was read')
    expect(receipts).toHaveTextContent("can't check who sent it")
  })

  it('counts many', async () => {
    await openWith(['a', 'b', 'c'].map((name) => back(`${name}@example.org`)))
    expect(await screen.findByText('3 read receipts came back')).toBeInTheDocument()
  })

  it('says, of many, that one came from elsewhere', async () => {
    await openWith([...['a', 'b'].map((name) => back(`${name}@example.org`)), back('c@example.net', { asked: false })])
    expect(
      await screen.findByText('3 read receipts came back · 1 from an address it did not go to'),
    ).toBeInTheDocument()
  })
})
