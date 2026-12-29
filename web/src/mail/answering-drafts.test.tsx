import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import type { AnsweringDraft } from '@/api/mail.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { body, composer, field, firstRef, inbox, state } from '@/test/compose.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { bodiesTo, fakeDraft, type FakeMailState, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

const ALICE: UserJson = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }
const ANSWERING = '/api/v1/mail/drafts/answering'
const DRAFT = { seen: true, flagged: false, answered: false, forwarded: false, draft: true, handled: false }

const reply = fakeDraft(WORK, 40, { compose_id: 'reply-1', to: [{ name: '', address: 'ada@example.org' }], subject: 'Re: Message 2', text: 'So far' })
/** The draft `reply` as the index has it, answering the message with this Message-ID. */
const answering = (answers: string, fields: Partial<AnsweringDraft> = {}): AnsweringDraft => ({
  ref: reply.ref,
  account_id: WORK,
  answers,
  message_id: '<reply-1@example.org>',
  saved_at: '2026-10-30T10:00:00+00:00',
  preview: 'So far',
  scheduled: null,
  ...fields,
})

/** Two messages listed alone, the first with a reply begun. */
function begun(fields: Partial<FakeMailState> = {}): FakeMailState {
  return state({
    views: Object.fromEntries(inbox.map((item, index) => [item.ref, messageView(item, { message_id: `<m${String(index)}@example.org>` })])),
    drafts: [reply],
    answering: [answering('<m0@example.org>')],
    ...fields,
  })
}

const card = (): Promise<HTMLElement> => screen.findByRole('region', { name: 'Draft replies' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the drafts that answer a message', () => {
  it('show on it, marked as drafts, and go on in the composer', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(begun())
    renderMailApp(`/mail?message=${firstRef}`)

    const shown = await card()
    expect(shown).toHaveTextContent('Draft reply')
    expect(shown).toHaveTextContent('So far')
    expect(bodiesTo(fetchMock, ANSWERING)).toEqual([{ message_ids: ['<m0@example.org>'] }])
    await expectNoAxeViolations(document.body)

    await user.click(within(shown).getByRole('button', { name: 'Continue' }))
    const form = await composer('Draft')
    expect(field(form, 'Subject')).toHaveValue('Re: Message 2')
    expect(await body(form)).toHaveValue('So far')
  })

  it('do not show on a message none answers', async () => {
    const other = inbox[1]?.ref ?? ''
    const fetchMock = stubMailApi(begun())
    renderMailApp(`/mail?message=${other}`)

    await screen.findByRole('heading', { name: 'Message 1' })
    await waitFor(() => {
      expect(bodiesTo(fetchMock, ANSWERING)).toEqual([{ message_ids: ['<m1@example.org>'] }])
    })
    expect(screen.queryByRole('region', { name: 'Draft replies' })).not.toBeInTheDocument()
  })

  it('leave the message as it is when they cannot be read', async () => {
    const fetchMock = stubMailApi(begun({ refuse: { [`POST ${ANSWERING}`]: { status: 503, body: {} } } }))
    renderMailApp(`/mail?message=${firstRef}`)

    expect(await screen.findByText('Body of Message 2')).toBeInTheDocument()
    await waitFor(() => {
      expect(bodiesTo(fetchMock, ANSWERING)).toHaveLength(1)
    })
    expect(screen.queryByRole('region', { name: 'Draft replies' })).not.toBeInTheDocument()
    // The live regions errors are read out from stay empty.
    for (const region of screen.queryAllByRole('alert')) {
      expect(region).toBeEmptyDOMElement()
    }
  })

  it('each show, one held to send later saying when, and one whose send failed', async () => {
    const second = answering('<m0@example.org>', { ref: 'd2', message_id: null, preview: 'Another', scheduled: { send_at: '2026-12-16T09:00:00+00:00', failed: false } })
    const third = answering('<m0@example.org>', { ref: 'd3', message_id: null, preview: 'Failed one', scheduled: { send_at: '2026-12-16T09:00:00+00:00', failed: true } })
    stubMailApi(begun({ answering: [answering('<m0@example.org>'), second, third] }))
    renderMailApp(`/mail?message=${firstRef}`)

    const [plain, held, failed] = within(await card()).getAllByRole('listitem')
    expect(plain).not.toHaveTextContent(/Sends|Not sent/)
    expect(held).toHaveTextContent(/Another/)
    expect(held).toHaveTextContent(/Sends .*16/)
    expect(failed).toHaveTextContent('Not sent')
  })

  it('come and go as Drafts changes', async () => {
    stubEventSource()
    const fake = begun({ answering: [] })
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${firstRef}`)
    await screen.findByText('Body of Message 2')
    await waitFor(() => {
      expect(bodiesTo(fetchMock, ANSWERING)).toHaveLength(1)
    })
    // The account's folders are known by then: INBOX's changes are not Drafts'.
    await screen.findByRole('treeitem', { name: 'Drafts' })
    const changed = (folder: string): void => {
      act(() => {
        FakeEventSource.current()?.send('folder_changed', { account: WORK, folder, unread: 0, total: 1 })
      })
    }
    act(() => {
      FakeEventSource.current()?.open()
    })

    fake.answering = [answering('<m0@example.org>')]
    changed('Drafts')
    expect(await card()).toHaveTextContent('So far')

    const asked = bodiesTo(fetchMock, ANSWERING).length
    changed('INBOX')
    // Sent since.
    fake.answering = []
    changed('Drafts')
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Draft replies' })).not.toBeInTheDocument()
    })
    expect(bodiesTo(fetchMock, ANSWERING)).toHaveLength(asked + 1)
  })

  it('lead back to the one open in the composer', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(begun())
    renderMailApp(`/mail?compose=reply-1.${String(WORK)}`)
    await composer('Draft')

    await user.click(await screen.findByRole('link', { name: /Message 2/ }))
    await user.click(within(await card()).getByRole('button', { name: 'Back to draft' }))

    expect(field(await composer('Draft'), 'Subject')).toHaveValue('Re: Message 2')
    // The same editor: it was not read again.
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith(`/drafts/${reply.ref}`))).toHaveLength(1)
  })

  it('open as a message on an account in send mode off', async () => {
    const user = userEvent.setup()
    const item = messageItem(WORK, 'Drafts', 40, { ref: reply.ref, subject: 'Re: Message 2', flags: DRAFT })
    const fake = begun({ sendModes: { [WORK]: 'off' } })
    fake.views[reply.ref] = messageView(item, { message_id: '<reply-1@example.org>' })
    stubMailApi(fake)
    renderMailApp(`/mail?message=${firstRef}`)

    await user.click(within(await card()).getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('heading', { name: 'Re: Message 2' })).toBeInTheDocument()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })
})

describe('the drafts that answer a conversation', () => {
  const latest = messageItem(WORK, 'INBOX', 3, { subject: 'Re: plan', message_id: '<p3@example.org>', from: { name: 'Bob', address: 'bob@example.org' } })
  const first = messageItem(WORK, 'INBOX', 1, { subject: 'plan', message_id: '<p1@example.org>', from: { name: 'Ann', address: 'ann@example.org' } })
  const thread = (extra: Partial<FakeMailState> = {}): FakeMailState =>
    begun({
      messages: { '1/INBOX': [latest, first] },
      views: Object.fromEntries([latest, first].map((item) => [item.ref, messageView(item, { message_id: item.message_id })])),
      threads: { [latest.ref]: 'plan', [first.ref]: 'plan', [reply.ref]: 'plan' },
      answering: [answering('<p1@example.org>')],
      ...extra,
    })

  it('show whichever of its messages is read, one of another saying which it answers', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(thread())
    renderMailApp(`/mail?message=${latest.ref}&thread=${latest.ref}`, { user: ALICE })

    expect(await card()).toHaveTextContent(/Answers Ann/)
    // One request for the whole conversation.
    expect(bodiesTo(fetchMock, ANSWERING)).toEqual([{ message_ids: ['<p1@example.org>', '<p3@example.org>'] }])

    const list = screen.getByRole('navigation', { name: 'Conversation' })
    await user.click(within(list).getByRole('link', { name: /Ann/ }))
    await screen.findByRole('heading', { name: 'plan' })
    expect(await card()).not.toHaveTextContent(/Answers/)
  })

  it('are marked in its list, where Gmail lists them', async () => {
    // Written in Gmail's own web: its All Mail copy carries no \Draft.
    const listed = messageItem(WORK, '[Gmail]/All Mail', 4, { ref: reply.ref, subject: 'Re: plan', from: { name: 'Me', address: 'me@example.org' } })
    const fake = thread()
    fake.messages['1/[Gmail]/All Mail'] = [listed]
    stubMailApi(fake)
    renderMailApp(`/mail?message=${latest.ref}&thread=${latest.ref}`, { user: ALICE })

    await card()
    const list = screen.getByRole('navigation', { name: 'Conversation' })
    expect(within(list).getByRole('link', { name: /Me/ })).toHaveTextContent('Draft')
    expect(within(list).getByRole('link', { name: /Bob/ })).not.toHaveTextContent('Draft')
  })
})
