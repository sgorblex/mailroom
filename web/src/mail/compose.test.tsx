import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import type { ScheduledSend, SendResult } from '@/api/mail.ts'
import { formatDateTime } from '@/lib/format.ts'
import { bodiesTo, fakeDraft, type FakeMailState, HOME, messageItem, messageView, plainTextsAsked, queriesTo, refusal, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { openMessageMenu, renderMailApp } from '@/test/mail-app.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

import { addDays, wallTime } from './send-later.ts'
import { PINNED_ALERT_ID, PINNED_STATUS_ID } from './toast.tsx'

const inbox = [messageItem(WORK, 'INBOX', 2), messageItem(WORK, 'INBOX', 1)]
const [first] = inbox
const firstRef = first?.ref ?? ''
const firstLink = /Message 2/

function state(overrides: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 0, total: 2 },
        { path: 'Sent', role: 'sent', unread: 0, total: 0 },
        { path: 'Drafts', role: 'drafts', unread: 0, total: 0 },
        { path: 'Trash', role: 'trash', unread: 0, total: 0 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': inbox, '1/Sent': [], '1/Drafts': [], '2/INBOX': [] },
    views: Object.fromEntries(inbox.map((item) => [item.ref, messageView(item)])),
    ...overrides,
  }
}

const composer = (name: string | RegExp = 'New message'): Promise<HTMLElement> => screen.findByRole('form', { name })
const compose = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Compose' }))
  return composer()
}
/** The visible notice; the live region says the same. Three polls of a send take 4 s, so wait past them. */
const sentNotice = (text: string | RegExp = 'Sent.') => screen.findByText(text, { selector: 'p' })
/** A recipient field is a combobox (it suggests addresses), the rest text boxes. */
const field = (form: HTMLElement, name: string) => within(form).queryByRole('combobox', { name }) ?? within(form).getByRole('textbox', { name })
/** The body: a rich-text editor loads on its own, after the rest of the form, the first time at some length. */
const body = (form: HTMLElement) => within(form).findByRole('textbox', { name: 'Message' })

/** The compose live regions: the last of each kind, after the toast's and the toolbar's. */
function live(kind: 'polite' | 'assertive'): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(`[aria-live="${kind}"]`)].at(-1)
}

/** A `hold` for the first `target` request, and what lets it go. */
function holdFirst(target: string): { hold: NonNullable<FakeMailState['hold']>; release: () => void } {
  let release = (): void => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  return {
    hold: (request) => {
      if (request !== target || held) {
        return undefined
      }
      held = true
      return gate
    },
    release: () => {
      release()
    },
  }
}

const SAVE = 'POST /api/v1/mail/drafts'
/** The first autosave has gone out, unanswered or not. */
const firstSave = (fetchMock: ReturnType<typeof stubMailApi>) =>
  waitFor(
    () => {
      expect(savesOf(fetchMock)).toHaveLength(1)
    }
  )
const sendsOf = (fetchMock: ReturnType<typeof stubMailApi>) =>
  fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/send'))
const sendBodies = (fetchMock: ReturnType<typeof stubMailApi>) =>
  sendsOf(fetchMock).map(([, init]) => JSON.parse((init as RequestInit).body as string) as unknown)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('composing', () => {
  it('passes axe with the composer open, its toolbar and an attachment in the tray', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await body(form)
    await user.upload(within(form).getByLabelText('Attach files', { selector: 'input' }), new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    await within(form).findByText('notes.txt')
    await expectNoAxeViolations()
  })

  it('autosaves committed recipients only: a half-typed address cannot fail a save', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)

    await user.type(field(form, 'To'), 'ada@example.org,hal')
    await user.type(await body(form), 'Hello')
    // Leaving the field for the body has committed what it could, the rest stays typed.
    expect(field(form, 'To')).toHaveValue('hal')
    expect(field(form, 'To')).toHaveAttribute('aria-invalid', 'true')
    expect(field(form, 'To')).toHaveAccessibleDescription(/not an address/)

    await within(form).findByText('Saved')
    const [save] = savesOf(fetchMock)
    expect(save?.fields.to).toEqual([{ name: '', address: 'ada@example.org' }])
    expect(save?.fields.html).toBe('<p>Hello</p>')
    expect(save?.fields.ref).toBeNull()
  })

  it('replaces the draft from the latest ref, under one compose id', async () => {
    const user = userEvent.setup()
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'Subject'), 'One')
    await within(form).findByText('Saved')
    await user.type(field(form, 'Subject'), ' two')
    await within(form).findByText('Saved')

    const [one, two] = savesOf(fetchMock)
    expect(two?.fields.compose_id).toBe(one?.fields.compose_id)
    expect(two?.fields.ref).not.toBeNull()
    expect(fake.drafts).toHaveLength(1)
    expect(fake.drafts?.[0]?.subject).toBe('One two')
  })

  it('keeps the editor through sidebar links', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Still here')

    await user.click(await screen.findByRole('treeitem', { name: 'Sent' }))
    await screen.findByText('No messages in this folder.')
    expect(await body(await composer())).toHaveTextContent('Still here')
    await user.click(screen.getByRole('button', { name: /^Account: work/ }))
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'home' }))
    await waitFor(() => {
      expect(screen.getByRole('tree', { name: 'Folders of home' })).toBeInTheDocument()
    })
    expect(await body(await composer())).toHaveTextContent('Still here')
  })

  it('keeps the editor behind an opened message', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Back soon')

    await user.click(await screen.findByRole('link', { name: firstLink }))
    await screen.findByRole('heading', { name: 'Message 2' })
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to draft' }))
    const editor = await body(await composer())
    expect(editor).toHaveTextContent('Back soon')
    // The editor takes focus a frame after it is shown.
    await waitFor(() => {
      expect(editor).toHaveFocus()
    })
  })

  it('offers no compose action on an account in send mode off, and says why', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ sendModes: { [WORK]: 'off' } }))
    renderMailApp(`/mail?message=${firstRef}`)
    const button = await screen.findByRole('button', { name: 'Compose' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription(/Sending is off/)
    await user.click(button)
    const reply = await screen.findByRole('button', { name: 'Reply' })
    expect(reply).toHaveAttribute('aria-disabled', 'true')
    await user.click(reply)
    await user.keyboard('cr')
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })

  it('prints and downloads the open message whatever the send mode', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ sendModes: { [WORK]: 'off' } }))
    renderMailApp(`/mail?message=${firstRef}`)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      const print = within(await openMessageMenu()).getByRole('menuitem', { name: 'Print' })
      expect(print).not.toHaveAttribute('aria-disabled')
      await user.click(print)
      await user.click(within(await openMessageMenu()).getByRole('menuitem', { name: 'Download .eml' }))
      const [printed, saved] = click.mock.instances as unknown as HTMLAnchorElement[]
      expect(printed?.href).toMatch(/\/print$/)
      expect(printed?.target).toBe('_blank')
      expect(saved?.href).toMatch(/\/source$/)
      expect(saved?.hasAttribute('download')).toBe(true)
    } finally {
      click.mockRestore()
    }
  })

  it('flushes unsaved text on closing, and leaves no draft of nothing', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')

    let form = await compose(user)
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    expect(savesOf(fetchMock)).toHaveLength(0)

    form = await compose(user)
    await user.type(await body(form), 'Keep me')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    expect(savesOf(fetchMock).map((save) => save.fields.html)).toEqual(['<p>Keep me</p>'])
  })

  it('still saves under Strict Mode, whose trial unmount leaves an empty composer', async () => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail', { strict: true })
    const form = await compose(user)
    await user.type(await body(form), 'Hello')
    await within(form).findByText('Saved')
    expect(fake.drafts?.map((each) => each.text)).toEqual(['Hello'])
  })

  it('saves nothing later for a composer emptied and closed', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'x')
    await user.clear(await body(form))
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    await new Promise((resolve) => setTimeout(resolve, 2_300))
    expect(savesOf(fetchMock)).toHaveLength(0)
  })

  it('takes back a first save still on its way when the composer is emptied and closed', async () => {
    const user = userEvent.setup()
    const saves = holdFirst(SAVE)
    const fake = state({ hold: saves.hold })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'x')
    await firstSave(fetchMock)
    await user.clear(await body(form))
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    saves.release()
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(fake.drafts).toEqual([])
    })
  })

  it('asks before closing what could not be saved', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/drafts': refusal(429, 'busy') } }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Unsaved')
    await user.click(within(form).getByRole('button', { name: 'Close' }))

    const dialog = await screen.findByRole('dialog', { name: 'Not saved.' })
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(await body(form)).toHaveTextContent('Unsaved')
    expect(within(form).getByText(/Not saved\./)).toHaveTextContent('account is busy')
  })

  it('tells a screen reader of each failed save, not only the first', async () => {
    const user = userEvent.setup()
    const fake = state({ refuse: { [SAVE]: refusal(429, 'busy') } })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Unsaved')
    await within(form).findByText(/Not saved\./)
    await waitFor(() => {
      expect(live('assertive')).toHaveTextContent('Not saved.')
    })

    const retry = holdFirst(SAVE)
    fake.hold = retry.hold
    await user.click(within(form).getByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      expect(live('assertive')).toBeEmptyDOMElement()
    })
    retry.release()
    await waitFor(() => {
      expect(live('assertive')).toHaveTextContent('Not saved.')
    })
  })

  it('closes a draft whose save it cannot find yet, without asking: the text is stored', async () => {
    const user = userEvent.setup()
    const fake = state({ saveWithoutRef: true })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Stored')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(
      () => {
        expect(screen.queryByRole('form')).not.toBeInTheDocument()
      }
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fake.drafts?.map((each) => each.text)).toEqual(['Stored'])
  })

  it('leaves triage alone behind one of its dialogs', async () => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    const history = renderMailApp(`/mail?message=${firstRef}`)
    await screen.findByRole('heading', { name: 'Message 2' })
    await user.keyboard('c')
    const form = await composer()
    await user.type(await body(form), 'x')
    await user.click(within(form).getByRole('button', { name: 'Delete draft' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete draft' })

    await user.keyboard('#j')
    expect(fake.messages['1/Trash'] ?? []).toEqual([])
    expect(fake.messages['1/INBOX']).toHaveLength(2)
    expect(history.location.search).toContain(firstRef)
    expect(dialog).toBeVisible()
  })

  it('flushes text alone, with keepalive, when the page goes', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.upload(within(form).getByLabelText('Attach files', { selector: 'input' }), new File(['x'], 'big.bin'))
    await user.type(await body(form), 'Bye')

    fireEvent(window, new Event('pagehide'))
    await waitFor(() => {
      expect(savesOf(fetchMock)).toHaveLength(1)
    })
    expect(savesOf(fetchMock)[0]).toMatchObject({ files: [], keepalive: true })
    expect(savesOf(fetchMock)[0]?.fields.html).toBe('<p>Bye</p>')
    // Still open, so the file goes with the next save.
    await waitFor(
      () => {
        expect(savesOf(fetchMock)[1]?.files).toEqual(['big.bin'])
      }
    )
  })

  it('brings the composer back after a reload', async () => {
    const draft = fakeDraft(WORK, 90, { text: 'Where I was' })
    stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.compose_id ?? ''}.1`)
    expect(await body(await composer('Draft'))).toHaveValue('Where I was')
  })

  it('names the open composer in the URL by its compose id, not by a ref', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    const history = renderMailApp('/mail')
    await compose(user)
    await waitFor(() => {
      expect(history.location.search).toMatch(/compose=[0-9a-f-]{36}\.1/)
    })
  })

  it('opens a new message filled as the mailto link the browser hands over asks', async () => {
    stubMailApi(state())
    const link = 'mailto:ada@example.org?cc=bob@example.org&subject=Tickets%20for%20Friday&body=Two%2C%20please'
    renderMailApp(`/mail?compose=${encodeURIComponent(link)}`)
    const form = await composer()
    expect(field(form, 'Subject')).toHaveValue('Tickets for Friday')
    // The folded line repeats To, so each address is looked for in its own field.
    expect(within(form).getByRole('list', { name: 'To recipients' })).toHaveTextContent('ada@example.org')
    expect(within(form).getByRole('list', { name: 'Cc recipients' })).toHaveTextContent('bob@example.org')
    expect(await body(form)).toHaveTextContent('Two, please')
  })

  it('starts a mailto link from an account that can send when the one shown cannot', async () => {
    stubMailApi(state({ sendModes: { [WORK]: 'off' } }))
    const history = renderMailApp(`/mail?compose=${encodeURIComponent('mailto:ada@example.org')}`)
    await composer()
    await waitFor(() => {
      expect(history.location.search).toMatch(new RegExp(`compose=[0-9a-f-]{36}\\.${String(HOME)}`))
    })
  })

  it('opens nothing for a composer that was never saved', async () => {
    stubMailApi(state())
    const history = renderMailApp('/mail?compose=00000000-0000-4000-8000-000000000001.1')
    await waitFor(() => {
      expect(history.location.search).not.toContain('compose')
    })
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })

  it('saves only on request when the server cannot replace drafts', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state({ autosave: false }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'a')
    await within(form).findByText(/saved only when you ask/)
    await user.type(await body(form), 'b')
    const save = await within(form).findByRole('button', { name: 'Save draft' })
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    expect(savesOf(fetchMock)).toHaveLength(1)
    await user.click(save)
    await waitFor(() => {
      expect(savesOf(fetchMock)).toHaveLength(2)
    })
  })
})

describe('replying and forwarding', () => {
  it('prefills a reply and writes nothing until it changes', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply' }))

    const form = await composer('Reply')
    expect(field(form, 'Subject')).toHaveValue('Re: Message 2')
    // The editor focuses itself a frame after it is created.
    const editor = await body(form)
    await waitFor(() => {
      expect(editor).toHaveFocus()
    })
    expect(within(form).getByRole('list', { name: 'To recipients' })).toHaveTextContent('sender2@example.org')
    expect(bodiesTo(fetchMock, '/api/v1/mail/drafts/prefill')).toEqual([{ ref: firstRef, mode: 'reply' }])

    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await screen.findByRole('heading', { name: 'Message 2' })
    expect(savesOf(fetchMock)).toHaveLength(0)
  })

  it('folds From, To and Subject of a reply into one line, which opens them', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply' }))

    const form = await composer('Reply')
    // Only a phone hides the fields (CSS): the line says who it goes to and about what.
    const unfold = within(form).getByRole('button', { name: /Show From, To and Subject/ })
    expect(unfold).toHaveAttribute('aria-expanded', 'false')
    expect(unfold).toHaveTextContent(/^To \S/)
    expect(unfold).toHaveTextContent('Re: Message 2')
    await user.click(unfold)
    const fold = within(form).getByRole('button', { name: 'Hide From, To and Subject' })
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(fold).toHaveFocus()
    await user.click(fold)
    expect(within(form).getByRole('button', { name: /Show From, To and Subject/ })).toHaveFocus()
  })

  it('opens the fields of a message with no one to write to yet, and of a send that names no one', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Forward' }))
    const forward = await composer('Forward')
    expect(within(forward).getByRole('button', { name: 'Hide From, To and Subject' })).toHaveAttribute('aria-expanded', 'true')
    await user.click(within(forward).getByRole('button', { name: 'Hide From, To and Subject' }))
    await user.click(within(forward).getByRole('button', { name: 'Send' }))
    expect(await within(forward).findByText('Name at least one recipient.')).toBeInTheDocument()
    expect(within(forward).getByRole('button', { name: 'Hide From, To and Subject' })).toBeInTheDocument()
  })

  it('reply all opens Cc, and a save carries what it answers', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply all' }))
    const form = await composer('Reply all')
    expect(within(form).getByRole('list', { name: 'Cc recipients' })).toHaveTextContent('me@example.org')
    // Folded, its line counts the copies apart from To.
    expect(within(form).getByRole('button', { name: /Show From, To and Subject/ })).toHaveTextContent(/and 1 in Cc or Bcc/)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(savesOf(fetchMock)[0]?.fields.answers).toBe(firstRef)
    expect(savesOf(fetchMock)[0]?.fields.forwards).toBeNull()
  })

  it('offers a forward\'s attachments as keep entries the user can drop', async () => {
    const user = userEvent.setup()
    const part = (number: string, name: string) => ({ part: number, name, type: 'text/plain', size: 10 })
    const fake = state()
    if (first !== undefined) {
      fake.views[firstRef] = messageView(first, { attachments: [part('2', 'a.txt'), part('3', 'b.txt')] })
    }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Forward' }))
    const form = await composer('Forward')
    await user.click(within(form).getByRole('button', { name: 'Remove a.txt' }))
    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(savesOf(fetchMock)[0]?.fields.keep).toEqual([{ ref: firstRef, part: '3' }])
    expect(savesOf(fetchMock)[0]?.fields.answers).toBeNull()
    expect(savesOf(fetchMock)[0]?.fields.forwards).toBe(firstRef)
  })

  it('quotes only the text selected in the message, by button or shortcut', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    const select = (element: HTMLElement, end: number): void => {
      const node = element.firstChild
      if (node !== null) {
        document.getSelection()?.setBaseAndExtent(node, 0, node, end)
      }
    }

    select(await screen.findByText('Body of Message 2'), 7)
    await user.click(screen.getByRole('button', { name: 'Reply' }))
    const form = await composer('Reply')
    expect((await body(form)).querySelector('blockquote')).toHaveTextContent(/^Body of$/)
    await user.click(within(form).getByRole('button', { name: 'Close' }))

    select(await screen.findByText('Body of Message 2'), 4)
    await user.keyboard('a')
    await user.click(within(await composer('Reply all')).getByRole('button', { name: 'Close' }))

    select(await screen.findByRole('heading', { name: 'Message 2' }), 3)
    await user.keyboard('r')
    await composer('Reply')
    expect(bodiesTo(fetchMock, '/api/v1/mail/drafts/prefill')).toEqual([
      { ref: firstRef, mode: 'reply', quote: 'Body of' },
      { ref: firstRef, mode: 'reply_all', quote: 'Body' },
      { ref: firstRef, mode: 'reply' },
    ])
  })

  it('has shortcuts for each, none while a composer is open', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await screen.findByRole('heading', { name: 'Message 2' })

    await user.keyboard('f')
    const form = await composer('Forward')
    await user.click(within(form).getByRole('heading', { name: 'Forward' }))
    await user.keyboard('rac')
    expect(await composer('Forward')).toBe(form)
    expect(bodiesTo(fetchMock, '/api/v1/mail/drafts/prefill')).toHaveLength(1)

    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await screen.findByRole('heading', { name: 'Message 2' })
    await user.keyboard('a')
    await composer('Reply all')
  })

  it('c writes a new message on the account shown', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail?account=2')
    await screen.findByRole('tree', { name: 'Folders of home' })
    await user.keyboard('c')
    const form = await composer()
    await user.type(await body(form), 'From home')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock)[0]?.fields.account).toBe(HOME)
    })
  })
})

describe('identities', () => {
  it('chooses among them, the default first', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(
      state({
        identities: {
          [WORK]: [
            { address: 'me@work.example', name: 'Me', default: true },
            { address: 'alias@work.example', name: null },
          ],
        },
      }),
    )
    renderMailApp('/mail')
    const form = await compose(user)
    const from = within(form).getByRole('combobox', { name: 'From' })
    expect(from).toHaveValue('me@work.example')
    await user.selectOptions(from, 'alias@work.example')
    await user.type(field(form, 'Subject'), 'From my alias')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock)[0]?.fields.from).toBe('alias@work.example')
    })
  })

  it('offers those of every account that can send, the draft moving to the one chosen', async () => {
    const user = userEvent.setup()
    const identities = {
      [WORK]: [{ address: 'me@work.example', name: 'Me', default: true }],
      [HOME]: [{ address: 'me@home.example', name: 'Me', default: true }],
    }
    const signatures = {
      [WORK]: { 'me@work.example': [{ id: 1, name: 'Work', html: '<p>At work</p>', text: 'At work', default: true }] },
      [HOME]: { 'me@home.example': [{ id: 2, name: 'Home', html: '<p>At home</p>', text: 'At home', default: true }] },
    }
    const fake = state({ identities, signatures })
    const fetchMock = stubMailApi(fake)
    const history = renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    await user.type(field(form, 'Subject'), 'Moving')
    await firstSave(fetchMock)
    const from = within(form).getByRole('combobox', { name: 'From' })
    expect(within(from).getAllByRole('group').map((group) => group.getAttribute('label'))).toEqual(['work', 'home'])

    await user.selectOptions(from, 'me@home.example')

    expect(from).toHaveValue('me@home.example')
    await waitFor(() => {
      expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('At home')
    })
    expect(editor).not.toHaveTextContent('At work')
    await waitFor(
      () => {
        expect(fake.drafts).toMatchObject([{ account: HOME, from: 'me@home.example', subject: 'Moving', text: expect.stringContaining('At home') as string }])
      }
    )
    const [before, after] = savesOf(fetchMock).map((save) => save.fields)
    expect(after?.compose_id).toBe(before?.compose_id)
    expect(after?.ref).not.toBeNull()
    await waitFor(() => {
      expect(history.location.search).toContain(`compose=${before?.compose_id ?? ''}.${String(HOME)}`)
    })
    // The same composer, not one opened again from the URL.
    expect(form).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/drafts/find'))).toEqual([])
  })

  it('sends with the signature of the account just chosen, however slow to read', async () => {
    const user = userEvent.setup()
    const identities = { [WORK]: [{ address: 'me@work.example', name: null }], [HOME]: [{ address: 'me@home.example', name: null }] }
    const atHome = { id: 1, name: 'Home', html: '<p>At home</p>', text: 'At home', default: true }
    const signatures = { [HOME]: { 'me@home.example': [atHome] } }
    let read = (): void => undefined
    const reading = new Promise<void>((resolve) => {
      read = resolve
    })
    const hold = (request: string) => (request === `GET /api/v1/accounts/${String(HOME)}/signatures` ? reading : undefined)
    const fetchMock = stubMailApi(state({ identities, signatures, hold }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ana@example.org ')
    await user.type(await body(form), 'Hello')
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'me@home.example')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(sendsOf(fetchMock)).toEqual([])
    read()
    await waitFor(() => {
      expect(sendsOf(fetchMock)).toHaveLength(1)
    })
    expect(savesOf(fetchMock).at(-1)?.fields).toMatchObject({ account: HOME })
    expect(savesOf(fetchMock).at(-1)?.fields.html).toContain('At home')
  })

  it('goes back to the account of a draft whose send does not let it move', async () => {
    const user = userEvent.setup()
    const identities = { [WORK]: [{ address: 'me@work.example', name: null }], [HOME]: [{ address: 'me@home.example', name: null }] }
    const fake = state({ identities })
    const fetchMock = stubMailApi(fake)
    const history = renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'Subject'), 'Sent in another tab')
    await firstSave(fetchMock)
    await within(form).findByText('Saved')
    const send = { send_id: 's1', state: 'unknown', code: null }
    const body = { detail: { code: 'draft_not_editable', message: 'Sent', send } }
    fake.refuse = { [SAVE]: { status: 409, body } }
    const from = within(form).getByRole('combobox', { name: 'From' })
    await user.selectOptions(from, 'me@home.example')
    await within(form).findByText(/can't be changed here/)
    expect(from).toHaveValue('me@work.example')
    await user.click(await within(form).findByRole('button', { name: 'Open Sent' }))
    await waitFor(() => {
      expect(history.location.search).toContain(`account=${String(WORK)}`)
    })
  })

  it('leaves out the accounts in send mode off', async () => {
    const user = userEvent.setup()
    const identities = { [WORK]: [{ address: 'me@work.example', name: null }], [HOME]: [{ address: 'me@home.example', name: null }] }
    stubMailApi(state({ identities, sendModes: { [HOME]: 'off' } }))
    renderMailApp('/mail')
    const form = await compose(user)
    expect(within(form).queryByRole('combobox', { name: 'From' })).not.toBeInTheDocument()
    expect(within(form).getByText('me@work.example')).toBeInTheDocument()
  })

  it('finds a draft in the account it was moving to when that save loses its answer', async () => {
    const user = userEvent.setup()
    const identities = { [WORK]: [{ address: 'me@work.example', name: null }], [HOME]: [{ address: 'me@home.example', name: null }] }
    const fake = state({ identities })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'Subject'), 'Moving')
    await firstSave(fetchMock)
    await within(form).findByText('Saved')
    fake.saveWithoutRef = true
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'me@home.example')
    await waitFor(() => {
      expect(fake.drafts?.some((draft) => draft.account === HOME)).toBe(true)
    })
    fake.unindexed = []
    const moved = fake.drafts?.find((draft) => draft.account === HOME)?.ref
    await user.type(field(form, 'Subject'), ' on')
    await waitFor(
      () => {
        expect(savesOf(fetchMock).at(-1)?.fields).toMatchObject({ account: HOME, subject: 'Moving on' })
      }
    )
    expect(savesOf(fetchMock).at(-1)?.fields.ref).toBe(moved)
  })
})

describe('signatures', () => {
  const identities = {
    [WORK]: [
      { address: 'me@work.example', name: 'Me', default: true },
      { address: 'alias@work.example', name: null },
      { address: 'bare@work.example', name: null },
    ],
  }
  const signatures = {
    [WORK]: {
      'me@work.example': [
        { id: 1, name: 'Full', html: '<p>Me, <strong>at work</strong></p>', text: 'Me, at work', default: true },
        { id: 2, name: 'Short', html: '<p>M.</p>', text: 'M.', default: false },
      ],
      'alias@work.example': [{ id: 3, name: 'Alias', html: '<p>The alias</p>', text: 'The alias', default: true }],
    },
  }

  it('start a new message with its identity\'s, swapped with From while untouched', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state({ identities, signatures }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    expect(editor.querySelector('[data-mailroom-signature] strong')).toHaveTextContent('at work')
    const from = within(form).getByRole('combobox', { name: 'From' })

    await user.selectOptions(from, 'alias@work.example')
    await waitFor(() => {
      expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('The alias')
    })
    expect(editor).not.toHaveTextContent('at work')
    await user.selectOptions(from, 'bare@work.example')
    await waitFor(() => {
      expect(editor).not.toHaveTextContent('The alias')
    })
    await user.selectOptions(from, 'me@work.example')
    await waitFor(() => {
      expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('Me, at work')
    })
    await user.type(field(form, 'Subject'), 'Signed')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe('<p></p><div data-mailroom-signature=""><p>Me, <strong>at work</strong></p></div>')
    })
  })

  it('stay whole when the editor cannot hold them, shown in a frame without scripts and saved as they are', async () => {
    const user = userEvent.setup()
    const card = '<table><tbody><tr><td style="color:#c00">Me</td><td>Acme</td></tr></tbody></table>'
    const rich = { id: 4, name: 'Card', html: card, text: 'Me Acme', default: true }
    const kept = `<div data-mailroom-signature="">${card}</div>`
    const all = { [WORK]: { ...signatures[WORK], 'me@work.example': [rich] } }
    const fetchMock = stubMailApi(state({ identities, signatures: all }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const shown = within(editor).getByRole('img', { name: 'Me Acme' })
    expect(shown.querySelector('iframe')).toHaveAttribute('sandbox', 'allow-same-origin')
    expect(within(form).getByRole('combobox', { name: 'Signature' })).toHaveDisplayValue('Card')
    await user.type(field(form, 'Subject'), 'Signed')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe(`<p></p>${kept}`)
    })
  })

  it('opened again in a draft stay whole, and are swapped with From', async () => {
    const user = userEvent.setup()
    const card = '<h3>Me <img src="cid:logo@mailroom" alt=""></h3>'
    const rich = { id: 4, name: 'Card', html: '<h3>Me</h3>', text: 'Me', default: true }
    const draft = fakeDraft(WORK, 42, { html: `<p>Hi</p><div data-mailroom-signature="">${card}</div>`, compose_id: 'd'.repeat(32) })
    stubMailApi(state({ identities, signatures: { [WORK]: { ...signatures[WORK], 'me@work.example': [rich] } }, drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const again = await composer('Draft')
    const reopened = await body(again)
    expect(within(reopened).getByRole('img', { name: 'Me' })).toBeInTheDocument()
    await user.selectOptions(within(again).getByRole('combobox', { name: 'From' }), 'alias@work.example')
    await waitFor(() => {
      expect(reopened.querySelector('[data-mailroom-signature]')).toHaveTextContent('The alias')
    })
    expect(within(reopened).queryByRole('img')).not.toBeInTheDocument()
  })

  it('leave no draft of a new message holding only its signature, swapped by From', async () => {
    const user = userEvent.setup()
    const fake = state({ identities, signatures })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'alias@work.example')
    await waitFor(() => {
      expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('The alias')
    })
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    await new Promise((resolve) => setTimeout(resolve, 2_300))
    expect(fake.drafts ?? []).toEqual([])
  })

  it('open a reply without them when they cannot be read', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ identities, signatures, refuse: { [`GET /api/v1/accounts/${String(WORK)}/signatures`]: { status: 503, body: {} } } }))
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply' }))
    const editor = await body(await composer('Reply'))
    expect(editor.querySelector('blockquote')).toBeInTheDocument()
    expect(editor).not.toHaveTextContent('at work')
  })

  it('stay as the user changed them when From changes', async () => {
    const user = userEvent.setup()
    const draft = fakeDraft(WORK, 42, {
      from: 'me@work.example',
      html: '<p>Hi</p><div data-mailroom-signature=""><p>Me, changed</p></div>',
      text: 'Hi\n\nMe, changed',
    })
    stubMailApi(state({ identities, signatures, drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    const editor = await body(form)
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'alias@work.example')
    expect(within(form).getByRole('combobox', { name: 'From' })).toHaveValue('alias@work.example')
    expect(editor).toHaveTextContent('Me, changed')
    expect(editor).not.toHaveTextContent('The alias')
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(picker).toHaveDisplayValue('Edited')

    // Picked by the user, one takes the place of what they edited.
    await user.selectOptions(picker, 'Alias')
    expect(editor).not.toHaveTextContent('Me, changed')
    expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('The alias')
    expect(within(picker).queryByRole('option', { name: 'Edited' })).not.toBeInTheDocument()
  })

  it('are picked among the address\'s, or none', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state({ identities, signatures }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Full', 'Short', 'None'])
    expect(picker).toHaveDisplayValue('Full')

    await user.selectOptions(picker, 'Short')
    expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('M.')
    expect(editor).not.toHaveTextContent('at work')
    await user.selectOptions(picker, 'None')
    expect(editor).not.toHaveTextContent('M.')
    await user.selectOptions(picker, 'Short')
    expect(editor.querySelectorAll('[data-mailroom-signature]')).toHaveLength(1)

    const from = within(form).getByRole('combobox', { name: 'From' })
    await user.selectOptions(from, 'bare@work.example')
    await waitFor(() => {
      expect(within(form).queryByRole('combobox', { name: 'Signature' })).not.toBeInTheDocument()
    })
    await user.selectOptions(from, 'me@work.example')
    expect(await within(form).findByRole('combobox', { name: 'Signature' })).toHaveDisplayValue('Full')
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Signature' }), 'Short')
    await user.type(field(form, 'Subject'), 'Signed')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe('<p></p><div data-mailroom-signature=""><p>M.</p></div>')
    })
  })

  it('stay out once None is picked, whatever From is, until another is', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ identities, signatures }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Signature' }), 'None')
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'alias@work.example')
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(picker).toHaveDisplayValue('None')
    expect(editor).not.toHaveTextContent('The alias')
    await user.selectOptions(picker, 'Alias')
    await user.selectOptions(within(form).getByRole('combobox', { name: 'From' }), 'me@work.example')
    expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('Me, at work')
  })

  it('show the one a draft holds', async () => {
    const short = fakeDraft(WORK, 42, {
      from: 'me@work.example',
      html: '<p>Hi</p><div data-mailroom-signature=""><p>M.</p></div>',
      text: 'Hi\n\nM.',
    })
    stubMailApi(state({ identities, signatures, drafts: [short] }))
    renderMailApp(`/mail?compose=${short.ref}`)
    expect(within(await composer('Draft')).getByRole('combobox', { name: 'Signature' })).toHaveDisplayValue('Short')
  })

  it('go into a body without a block', async () => {
    const user = userEvent.setup()
    const bare = fakeDraft(WORK, 43, { from: 'me@work.example', html: '<p>Hi</p><p>Bye</p>', text: 'Hi\nBye' })
    stubMailApi(state({ identities, signatures, drafts: [bare] }))
    renderMailApp(`/mail?compose=${bare.ref}`)
    const form = await composer('Draft')
    const editor = await body(form)
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(picker).toHaveDisplayValue('None')
    await user.selectOptions(picker, 'Full')
    expect(editor.lastElementChild).toHaveAttribute('data-mailroom-signature')
    expect(editor.lastElementChild).toHaveTextContent('Me, at work')
  })

  it('are picked in plain text too', async () => {
    const user = userEvent.setup()
    const draft = fakeDraft(WORK, 42, { from: 'me@work.example', html: null, text: 'Hi\n\n-- \nM.' })
    stubMailApi(state({ identities, signatures, drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    const text = await within(form).findByRole('textbox', { name: 'Message' })
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(picker).toHaveDisplayValue('Short')
    await user.selectOptions(picker, 'Full')
    expect(text).toHaveValue('Hi\n\n-- \nMe, at work')
    await user.selectOptions(picker, 'None')
    expect(text).toHaveValue('Hi')

    await user.selectOptions(picker, 'Short')
    await user.click(within(form).getByRole('button', { name: 'Rich text' }))
    const editor = await body(form)
    await waitFor(() => {
      expect(editor).toHaveFocus()
    })
    expect(picker).toHaveDisplayValue('Short')
    expect(editor.querySelector('[data-mailroom-signature]')).toHaveTextContent('M.')
  })
})

describe('attachments', () => {
  it('uploads a file once: later saves keep the draft\'s own part', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.upload(within(form).getByLabelText('Attach files', { selector: 'input' }), new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    await within(form).findByText('Saved')
    await user.type(await body(form), 'x')
    await within(form).findByText('Saved')

    const [one, two] = savesOf(fetchMock)
    expect(one?.files).toEqual(['notes.txt'])
    expect(two?.files).toEqual([])
    expect(two?.fields.keep).toEqual([{ ref: two?.fields.ref, part: '2' }])
  })

  it('are renamed in place, without uploading them again', async () => {
    const user = userEvent.setup()
    const fake = state()
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.upload(within(form).getByLabelText('Attach files', { selector: 'input' }), new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    await user.click(within(form).getByRole('button', { name: 'Rename notes.txt' }))
    const name = within(form).getByRole('textbox', { name: 'New name for notes.txt' })
    expect(name).toHaveFocus()
    // The extension stays: only the name before it is selected.
    await user.keyboard('plan')
    expect(name).toHaveValue('plan.txt')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(within(form).getByRole('button', { name: 'Rename plan.txt' })).toHaveFocus()
    })
    await within(form).findByText('Saved')

    // Saved, it is the draft's own part, whose field a save under way leaves open.
    await user.click(within(form).getByRole('button', { name: 'Rename plan.txt' }))
    await user.keyboard('final{Enter}')
    await waitFor(
      () => {
        expect(fake.drafts?.at(-1)?.parts).toMatchObject([{ name: 'final.txt' }])
      }
    )
    expect(savesOf(fetchMock).map((save) => save.files)).toEqual([['plan.txt'], []])

    await user.click(within(form).getByRole('button', { name: 'Rename final.txt' }))
    await user.keyboard('other{Escape}')
    expect(within(form).getByText('final.txt')).toBeInTheDocument()
    expect(form).toBeInTheDocument()
  })

  it('opens the file picker from Attach in the header, whose input takes no tab stop of its own', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const input = within(form).getByLabelText<HTMLInputElement>('Attach files', { selector: 'input' })
    const picked = vi.spyOn(input, 'click')
    await user.click(within(form).getByRole('button', { name: 'Attach files' }))
    expect(picked).toHaveBeenCalledTimes(1)
    expect(input).toHaveAttribute('tabindex', '-1')
  })

  it('says early what is over the limits', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ attachmentMaxMb: 1 }))
    renderMailApp('/mail')
    const form = await compose(user)
    const input = within(form).getByLabelText('Attach files', { selector: 'input' })
    await user.upload(input, new File([new ArrayBuffer(2 ** 21)], 'big.bin'))
    expect(await within(form).findByRole('alert')).toHaveTextContent('1 MB')
    expect(input).toHaveAccessibleDescription(/1 MB/)
    expect(within(form).queryByText('big.bin')).not.toBeInTheDocument()
  })

  it('go with a draft deleted elsewhere: the text is saved again, and the user is told', async () => {
    const user = userEvent.setup()
    const parts = [{ part: '2', name: 'notes.pdf', type: 'application/pdf', size: 10 }]
    const draft = fakeDraft(WORK, 41, { text: 'Mine', parts })
    const fake = state({ drafts: [draft] })
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    expect(within(form).getByText('notes.pdf')).toBeInTheDocument()

    fake.drafts = []
    await user.type(await body(form), ' more')
    await within(form).findByText(/went with it/)
    await within(form).findByText('Saved')
    expect(savesOf(fetchMock).at(-1)?.fields.keep).toEqual([])
    expect(fake.drafts).toHaveLength(1)
    expect(fake.drafts[0]?.text).toBe('Mine more')
    expect(within(form).queryByText('notes.pdf')).not.toBeInTheDocument()
  })
})

describe('drafts', () => {
  const draft = fakeDraft(WORK, 40, {
    to: [{ name: '', address: 'ada@example.org' }],
    subject: 'Half written',
    text: 'So far',
  })
  const item = messageItem(WORK, 'Drafts', 40, { ref: draft.ref, subject: draft.subject, flags: { seen: false, flagged: false, answered: false, forwarded: false, draft: true, handled: false } })
  const withDraft = (fields: Partial<typeof draft> = {}): FakeMailState =>
    state({
      messages: { '1/INBOX': inbox, '1/Sent': [], '1/Drafts': [item], '2/INBOX': [] },
      views: { [item.ref]: messageView(item) },
      drafts: [{ ...draft, ...fields }],
    })

  it('open in the composer, and are not marked read', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(withDraft())
    renderMailApp('/mail?folder=Drafts')
    await user.click(await screen.findByRole('link', { name: /Half written/ }))
    const form = await composer('Draft')
    expect(field(form, 'Subject')).toHaveValue('Half written')
    expect(await body(form)).toHaveValue('So far')
    expect(bodiesTo(fetchMock, '/api/v1/mail/messages/flag')).toEqual([])
  })

  it('open in the composer from All Mail, as Gmail lists them', async () => {
    const user = userEvent.setup()
    const inAllMail = { ...item, folder: '[Gmail]/All Mail' }
    const fake = withDraft()
    fake.folders[WORK] = [...(fake.folders[WORK] ?? []), { path: '[Gmail]/All Mail', role: 'all', unread: 0, total: 1 }]
    fake.messages['1/[Gmail]/All Mail'] = [inAllMail]
    fake.views = { [item.ref]: messageView(inAllMail) }
    stubMailApi(fake)
    renderMailApp('/mail?folder=%5BGmail%5D%2FAll%20Mail')
    await user.click(await screen.findByRole('link', { name: /Half written/ }))
    expect(field(await composer('Draft'), 'Subject')).toHaveValue('Half written')
  })

  it('open in the composer from Drafts by their All Mail copy, also without \\Draft', async () => {
    const user = userEvent.setup()
    // Written in Gmail's own web: its All Mail copy, listed under Drafts, carries no \Draft.
    const unflagged = { ...item.flags, draft: false }
    const inAllMail = { ...item, folder: '[Gmail]/All Mail', listed_folder: 'Drafts', flags: unflagged }
    const fake = withDraft()
    fake.folders[WORK] = [...(fake.folders[WORK] ?? []), { path: '[Gmail]/All Mail', role: 'all', unread: 0, total: 1 }]
    fake.messages['1/Drafts'] = [inAllMail]
    fake.views = { [item.ref]: messageView(inAllMail) }
    stubMailApi(fake)
    renderMailApp('/mail?folder=Drafts')
    await user.click(await screen.findByRole('link', { name: /Half written/ }))
    expect(field(await composer('Draft'), 'Subject')).toHaveValue('Half written')
  })

  it('show as a message on an account in send mode off', async () => {
    const fake = withDraft()
    fake.sendModes = { [WORK]: 'off' }
    stubMailApi(fake)
    renderMailApp(`/mail?folder=Drafts&message=${item.ref}`)
    await screen.findByRole('heading', { name: 'Half written' })
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })

  describe('with a send held for later', () => {
    const SCHEDULED = '9'
    const heldLater = (fake: FakeMailState, fields: Partial<ScheduledSend> = {}): FakeMailState => {
      const sendAt = new Date(Date.now() + 86_400_000).toISOString()
      fake.scheduled = {
        [SCHEDULED]: {
          scheduled_id: SCHEDULED,
          account: WORK,
          ref: draft.ref,
          subject: draft.subject,
          recipients: ['ada@example.org'],
          send_at: sendAt,
          remaining_ms: 86_400_000,
          state: 'held',
          code: null,
          by: 'user',
          app: null,
          polls: 0,
          ...fields,
        },
      }
      return fake
    }
    const calls = (fetchMock: ReturnType<typeof stubMailApi>) =>
      fetchMock.mock.calls.map(([path, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(path), 'http://mailroom.test').pathname}`)

    it('say so, and the first change cancels it before anything is saved', async () => {
      const user = userEvent.setup()
      const fake = heldLater(withDraft())
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
      const form = await composer('Draft')
      expect(await within(form).findByText(/^Scheduled for .+\. Changing this draft cancels the scheduled send\.$/)).toBeInTheDocument()

      await user.type(field(form, 'Subject'), ' now')

      expect(await within(form).findByText('The scheduled send was cancelled: this is a normal draft now.')).toBeInTheDocument()
      expect(fake.scheduled).toEqual({})
      await user.click(within(form).getByRole('button', { name: 'Close' }))
      await waitFor(() => {
        expect(screen.queryByRole('form')).not.toBeInTheDocument()
      })
      const sequence = calls(fetchMock)
      const cancelled = sequence.indexOf(`DELETE /api/v1/mail/scheduled/${SCHEDULED}`)
      expect(cancelled).toBeGreaterThan(-1)
      expect(sequence.filter((call) => call.startsWith('DELETE /api/v1/mail/scheduled/'))).toHaveLength(1)
      expect(sequence.indexOf(SAVE)).toBeGreaterThan(cancelled)
      expect(savesOf(fetchMock).at(-1)?.fields.subject).toBe('Half written now')
    })

    it('save nothing over it once the worker took it', async () => {
      const user = userEvent.setup()
      const fake = heldLater(withDraft())
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
      const form = await composer('Draft')
      await within(form).findByText(/^Scheduled for /)
      const held = fake.scheduled?.[SCHEDULED]
      if (held !== undefined) {
        held.state = 'sending'
      }

      await user.type(field(form, 'Subject'), '!')

      expect(await within(form).findByRole('alert')).toHaveTextContent('This draft is already being sent: changes here are not saved.')
      expect(field(form, 'Subject')).toHaveAttribute('readonly')
      await user.click(within(form).getByRole('button', { name: 'Close' }))
      await waitFor(() => {
        expect(screen.queryByRole('form')).not.toBeInTheDocument()
      })
      expect(savesOf(fetchMock)).toEqual([])
      expect(fake.drafts?.map((each) => each.subject)).toEqual(['Half written'])
    })

    it('name the app that scheduled it in the Scheduled list', async () => {
      const user = userEvent.setup()
      stubMailApi(heldLater(withDraft(), { by: 'agent', app: 'Helper' }))
      renderMailApp('/mail')
      await user.click(await screen.findByRole('button', { name: /Scheduled.*1 scheduled/ }))
      const list = await screen.findByRole('dialog', { name: 'Scheduled' })
      expect(within(list).getByText('Scheduled by Helper')).toBeInTheDocument()
    })
  })

  it('warn when they hold what plain text cannot', async () => {
    stubMailApi(withDraft({ lossy: true, compose_id: null }))
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    expect(within(await composer('Draft')).getByText(/keeps only its plain text/)).toBeInTheDocument()
  })

  it('ask for a read receipt from the send options, until it is removed', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(withDraft())
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    const form = await composer('Draft')
    const options = within(form).getByRole('button', { name: 'Send options' })
    await user.click(options)
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Ask for a read receipt' })
    expect(item).toHaveAttribute('aria-checked', 'false')
    await user.click(item)
    expect(within(form).getByText(/^Asks for a read receipt\./)).toBeInTheDocument()
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.asks_receipt).toBe(true)
    })
    await user.click(within(form).getByRole('button', { name: 'Do not ask for a read receipt' }))
    expect(within(form).queryByText(/^Asks for a read receipt\./)).not.toBeInTheDocument()
    expect(options).toHaveFocus()
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.asks_receipt).toBe(false)
    })
  })

  it('open asking for the read receipt they were saved with', async () => {
    stubMailApi(withDraft({ asks_receipt: true }))
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    expect(within(await composer('Draft')).getByText(/^Asks for a read receipt\./)).toBeInTheDocument()
  })

  it('give a foreign draft a compose id, and replace it on the next save', async () => {
    const user = userEvent.setup()
    const fake = withDraft({ compose_id: null })
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.type(await body(form), '!')
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(savesOf(fetchMock)).toHaveLength(1)
    })
    expect(savesOf(fetchMock)[0]?.fields).toMatchObject({ ref: draft.ref, text: 'So far!' })
    expect(savesOf(fetchMock)[0]?.fields.compose_id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('delete after asking', async () => {
    const user = userEvent.setup()
    const fake = withDraft()
    stubMailApi(fake)
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.click(within(form).getByRole('button', { name: 'Delete draft' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete draft' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete draft' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    expect(fake.drafts).toEqual([])
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /Half written/ })).not.toBeInTheDocument()
    })
  })

  it('leave the list up to date after a save', async () => {
    const user = userEvent.setup()
    stubMailApi(withDraft())
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.clear(field(form, 'Subject'))
    await user.type(field(form, 'Subject'), 'Renamed')
    await screen.findByRole('link', { name: /Renamed/ })
    expect(screen.queryByRole('link', { name: /Half written/ })).not.toBeInTheDocument()
  })

  it('stay open across their saves, each replacing the last', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(withDraft())
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.type(await body(form), ', and more')
    await within(form).findByText('Saved')
    await user.type(await body(await composer('Draft')), ' and again')
    await waitFor(
      () => {
        expect(savesOf(fetchMock)).toHaveLength(2)
      }
    )
    const [firstSave, secondSave] = savesOf(fetchMock)
    expect(firstSave?.fields.ref).toBe(draft.ref)
    expect(secondSave?.fields.ref).not.toBe(draft.ref)
    expect(secondSave?.fields.text).toBe('So far, and more and again')
    const reads = fetchMock.mock.calls.filter(([path]) => String(path).includes(`/drafts/${draft.ref}`))
    expect(reads).toHaveLength(1)
  })

  it('reopen with the unknown banner until settled', async () => {
    const send = { send_id: 's1', state: 'unknown' as const, code: null }
    stubMailApi(withDraft({ send }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    expect(within(form).getByText(/Can't confirm delivery/)).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Send anyway' })).toBeInTheDocument()
    expect(await body(form)).toBeEnabled()
    expect(within(form).queryByText(/can't be changed here/)).not.toBeInTheDocument()
  })

  it('open read-only when written elsewhere and held by a send, its ways out intact', async () => {
    const user = userEvent.setup()
    const send = { send_id: 's1', state: 'unknown' as const, code: null }
    const fake = withDraft({ compose_id: null, send })
    fake.sends = {
      [draft.ref]: { ...send, filed: null, rejected: [], notes: [], note_codes: [], settled: false, polls: 0 },
    }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')

    expect(within(form).getByText(/can't be changed here/)).toBeInTheDocument()
    expect(await body(form)).toHaveAttribute('readonly')
    expect(field(form, 'Subject')).toHaveAttribute('readonly')
    expect(field(form, 'To')).toBeDisabled()
    expect(within(form).getByRole('button', { name: 'Open Sent' })).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Delete draft' })).toBeInTheDocument()

    await user.click(within(form).getByRole('button', { name: 'Keep draft' }))
    expect(within(form).queryByText(/Can't confirm/)).not.toBeInTheDocument()
    expect(within(form).getByText(/can't be changed here/)).toBeInTheDocument()
    expect(await body(form)).toHaveAttribute('readonly')

    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await user.click(await within(form).findByRole('button', { name: 'Send anyway' }))
    const dialog = await screen.findByRole('dialog', { name: 'Send anyway' })
    await user.click(within(dialog).getByRole('button', { name: 'Send anyway' }))
    await sentNotice()
    expect(fake.delivered?.map((each) => each.text)).toEqual(['So far'])
    expect(savesOf(fetchMock)).toEqual([])
    expect(screen.queryByText(/Not saved/)).not.toBeInTheDocument()
  })

  it('open read-only when written elsewhere and already sent', async () => {
    const send = { send_id: 's1', state: 'sent' as const, code: null }
    stubMailApi(withDraft({ compose_id: null, send }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    expect(within(form).getByText(/can't be changed here/)).toBeInTheDocument()
    expect(within(form).getByText(/already sent/)).toBeInTheDocument()
    expect(await body(form)).toHaveAttribute('readonly')
    expect(within(form).getByRole('button', { name: 'Delete draft' })).toBeInTheDocument()
  })

  it('stay editable when written elsewhere after a failed send: no send holds them', async () => {
    const send = { send_id: 's1', state: 'failed' as const, code: 'server_error' }
    stubMailApi(withDraft({ compose_id: null, send }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    expect(await body(await composer('Draft'))).toBeEnabled()
  })

  it('turn read-only when a send from here leaves one written elsewhere unknown', async () => {
    const user = userEvent.setup()
    const fake = withDraft({ compose_id: null })
    fake.sendOutcome = { state: 'unknown' }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText(/Can't confirm/)

    await user.click(within(form).getByRole('button', { name: 'Keep draft' }))
    expect(await body(form)).toHaveAttribute('readonly')
    expect(savesOf(fetchMock)).toEqual([])
  })

  it('stay editable once saved here, as their key is their own from then on', async () => {
    const user = userEvent.setup()
    const fake = withDraft({ compose_id: null })
    fake.sendOutcome = { state: 'unknown' }
    stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.type(await body(form), '!')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText(/Can't confirm/)
    expect(await body(form)).toBeEnabled()
  })

  describe('written elsewhere, once a send from elsewhere took them', () => {
    const SEND = `POST /api/v1/mail/drafts/${draft.ref}/send`
    const send = (state: SendResult['state']): SendResult & { polls: number } => ({
      send_id: 's1',
      state,
      code: null,
      filed: state === 'sent' ? true : null,
      rejected: [],
      notes: [],
      note_codes: [],
      settled: state === 'sent',
      polls: 0,
    })
    const typeRefused = async (fake: FakeMailState, state: SendResult['state']) => {
      const user = userEvent.setup()
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send(state) }
      await user.type(await body(form), '!')
      await within(form).findByText(/can't be changed here/)
      return { user, fetchMock, form }
    }

    it('turn read-only on the refused save, the typed text kept and no new draft made', async () => {
      const fake = withDraft({ compose_id: null })
      const { fetchMock, form } = await typeRefused(fake, 'sent')

      expect(within(form).getByText(/already sent/)).toBeInTheDocument()
      expect(within(form).getByText('Not saved.')).toBeInTheDocument()
      expect(live('assertive')).toHaveTextContent(/can't be changed here/)
      expect(await body(form)).toHaveValue('So far!')
      expect(await body(form)).toHaveAttribute('readonly')
      expect(field(form, 'Subject')).toHaveAttribute('readonly')
      expect(field(form, 'To')).toBeDisabled()
      expect(within(form).getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true')
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      expect(savesOf(fetchMock)).toHaveLength(1)
    })

    it('keep the refused text selectable while that send still runs', async () => {
      const { form } = await typeRefused(withDraft({ compose_id: null }), 'sending')

      expect(await body(form)).toHaveValue('So far!')
      expect(await body(form)).toBeEnabled()
      expect(await body(form)).toHaveAttribute('readonly')
      expect(field(form, 'Subject')).toBeEnabled()
      expect(field(form, 'Subject')).toHaveAttribute('readonly')
      expect(field(form, 'To')).toBeDisabled()
    })

    it('do so when delivery took the draft away: a refused save is not a deleted draft', async () => {
      const fake = withDraft({ compose_id: null })
      const user = userEvent.setup()
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send('sent') }
      fake.drafts = []

      await user.type(await body(form), '!')

      await within(form).findByText(/can't be changed here/)
      expect(savesOf(fetchMock).map((save) => save.fields.ref)).toEqual([draft.ref])
      expect(fake.drafts).toEqual([])
    })

    it('leave Close warning that the refused edits are not saved', async () => {
      const { user, form } = await typeRefused(withDraft({ compose_id: null }), 'sent')

      await user.click(within(form).getByRole('button', { name: 'Close' }))

      expect(await screen.findByRole('dialog', { name: 'Not saved.' })).toBeInTheDocument()
      expect(screen.getByRole('form', { name: 'Draft' })).toBeInTheDocument()
    })

    it('offer no Send anyway while the form holds refused edits, its other ways out intact', async () => {
      const fake = withDraft({ compose_id: null })
      const { user, fetchMock, form } = await typeRefused(fake, 'unknown')

      expect(within(form).getByText(/Can't confirm/)).toBeInTheDocument()
      expect(within(form).queryByRole('button', { name: 'Send anyway' })).not.toBeInTheDocument()
      expect(within(form).getByRole('button', { name: 'Open Sent' })).toBeInTheDocument()
      expect(within(form).getByRole('button', { name: 'Delete draft' })).toBeInTheDocument()
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      expect(sendsOf(fetchMock)).toEqual([])
    })

    it('still offer Send anyway when nothing was refused', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null })
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send('unknown') }

      await user.click(within(form).getByRole('button', { name: 'Send' }))

      await within(form).findByRole('button', { name: 'Send anyway' })
      expect(savesOf(fetchMock)).toEqual([])
    })

    it('follow a send a save found running, and keep the text when it is delivered', async () => {
      const fake = withDraft({ compose_id: null })
      const { form } = await typeRefused(fake, 'sending')
      const running = fake.sends?.[draft.ref]
      if (running !== undefined) {
        Object.assign(running, send('sent'))
      }

      await within(form).findByText(/already sent/)

      expect(await body(form)).toHaveValue('So far!')
      expect(screen.queryByText('Sent.')).not.toBeInTheDocument()
    })

    it('stay busy when Send meets a send already running, so the draft cannot be deleted under it', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null })
      stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send('sending') }

      await user.type(await body(form), '!')
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      await within(form).findByText('Not saved.')
      await user.click(within(form).getByRole('button', { name: 'Delete draft' }))

      expect(screen.queryByRole('dialog', { name: /Delete/ })).not.toBeInTheDocument()
    })

    it('go back to editing, and saving what was typed, if the send it found running fails', async () => {
      const fake = withDraft({ compose_id: null })
      const { fetchMock, form } = await typeRefused(fake, 'sending')
      const running = fake.sends?.[draft.ref]
      if (running !== undefined) {
        Object.assign(running, send('failed'), { code: 'server_error' })
      }

      await within(form).findByText(/Not sent/)
      expect(await body(form)).not.toHaveAttribute('readonly')
      await waitFor(
        () => {
          expect(savesOf(fetchMock)).toHaveLength(2)
        }
      )
      expect(fake.drafts?.at(-1)?.text).toBe('So far!')
    })

    it('say so when Send finds it delivered, and save nothing', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null })
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send('sent') }
      fake.drafts = []

      await user.click(within(form).getByRole('button', { name: 'Send' }))

      await within(form).findByText(/already sent/)
      expect(await body(form)).toHaveAttribute('readonly')
      expect(savesOf(fetchMock)).toEqual([])
    })

    it('make no new draft after a lost Send whose retry finds it delivered', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null, to: [{ name: '', address: 'ada@example.org' }] })
      let lost = false
      fake.lose = (request) => {
        if (request !== SEND || lost) {
          return false
        }
        lost = true
        return true
      }
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')

      await user.click(within(form).getByRole('button', { name: 'Send' }))

      await sentNotice()
      expect(sendsOf(fetchMock)).toHaveLength(2)
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      expect(savesOf(fetchMock)).toEqual([])
      expect(fake.delivered).toHaveLength(1)
    })

    it('make no new draft after a lost Send whose retry says delivery is unknown', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null })
      fake.sendOutcome = { state: 'unknown' }
      let lost = false
      fake.lose = (request) => {
        if (request !== SEND || lost) {
          return false
        }
        lost = true
        fake.drafts = []
        return true
      }
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')

      await user.click(within(form).getByRole('button', { name: 'Send' }))

      await within(form).findByText(/Can't confirm/)
      expect(await body(form)).toHaveAttribute('readonly')
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      expect(savesOf(fetchMock)).toEqual([])
    })

    it('start over from the form after a confirmed Send anyway finds the draft gone', async () => {
      const user = userEvent.setup()
      const fake = withDraft({ compose_id: null })
      const fetchMock = stubMailApi(fake)
      renderMailApp(`/mail?compose=${draft.ref}`)
      const form = await composer('Draft')
      fake.sends = { [draft.ref]: send('unknown') }
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      await user.click(await within(form).findByRole('button', { name: 'Send anyway' }))
      fake.drafts = []

      await user.click(within(await screen.findByRole('dialog', { name: 'Send anyway' })).getByRole('button', { name: 'Send anyway' }))

      await waitFor(
        () => {
          expect(savesOf(fetchMock).map((save) => save.fields.ref)).toEqual([null])
        }
      )
      expect(await body(form)).not.toHaveAttribute('readonly')
    })
  })

  it('say that a stored draft Send refused is fixed by changing it', async () => {
    const user = userEvent.setup()
    const fake = withDraft({ compose_id: null, to: [{ name: '', address: 'ada@example.org' }] })
    stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    fake.refuse = { [`POST /api/v1/mail/drafts/${draft.ref}/send`]: refusal(400, 'invalid_argument') }

    await user.click(within(form).getByRole('button', { name: 'Send' }))

    expect(await within(form).findByText(/can't be sent as it is stored/)).toBeInTheDocument()
    expect(live('assertive')).toHaveTextContent(/Change anything in it/)
  })

  it('reopen following a send still running', async () => {
    const fake = withDraft({ send: { send_id: 's2', state: 'sending', code: null } })
    fake.sends = {
      [draft.compose_id ?? '']: {
        send_id: 's2',
        state: 'failed',
        code: 'server_error',
        filed: null,
        rejected: [],
        notes: [],
        note_codes: [],
        settled: false,
        polls: 0,
      },
    }
    stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    expect(within(form).getAllByText('Sending…').length).toBeGreaterThan(0)
    await within(form).findByText(/Not sent/)
  })

  it('say when they were already sent, and cannot be sent again', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(withDraft({ send: { send_id: 's3', state: 'sent', code: null } }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    expect(within(form).getByText(/already sent/)).toBeInTheDocument()

    const send = within(form).getByRole('button', { name: 'Send' })
    expect(send).toHaveAttribute('aria-disabled', 'true')
    await user.click(send)
    expect(sendsOf(fetchMock)).toHaveLength(0)
    expect(await composer('Draft')).toBe(form)
    expect(within(form).getByRole('button', { name: 'Delete draft' })).toBeInTheDocument()
  })

  it('never say Sent of a leftover whose key is spent: nothing went out', async () => {
    const user = userEvent.setup()
    const fake = withDraft()
    fake.sends = {
      [draft.compose_id ?? '']: {
        send_id: 's3',
        state: 'sent',
        code: null,
        filed: true,
        rejected: [],
        notes: [],
        note_codes: [],
        settled: true,
        polls: 0,
      },
    }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    await user.type(await body(form), ' and edited')
    await user.click(within(form).getByRole('button', { name: 'Send' }))

    await within(form).findByText(/already sent/)
    expect(live('assertive')).toHaveTextContent('already sent')
    expect(live('polite')).not.toHaveTextContent('Sent.')
    expect(screen.queryByText('Sent.', { selector: 'p' })).not.toBeInTheDocument()
    expect(await composer('Draft')).toBe(form)
    expect(fake.delivered).toBeUndefined()
    expect(fake.drafts?.at(-1)?.text).toBe('So far and edited')

    await user.click(within(form).getByRole('button', { name: 'Send' }))
    expect(sendsOf(fetchMock)).toHaveLength(1)
  })
})

describe('rich text', () => {
  /** The latest save, once the queue has settled on it. */
  const savedLast = async (form: HTMLElement, fetchMock: ReturnType<typeof stubMailApi>) => {
    await within(form).findByText('Saved')
    return savesOf(fetchMock).at(-1)
  }

  it('formats from the toolbar and its shortcuts, and saves HTML', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const toolbar = within(form).getByRole('toolbar', { name: 'Formatting' })

    await user.click(within(toolbar).getByRole('button', { name: 'Bold' }))
    expect(within(toolbar).getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
    await user.type(editor, 'Loud')
    await user.keyboard('{Control>}b{/Control}{Control>}i{/Control} soft')
    await user.click(within(toolbar).getByRole('button', { name: 'Bulleted list' }))

    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toBe('<ul><li><p><strong>Loud</strong><em> soft</em></p></li></ul>')
    expect(save?.fields.text).toBe('')
  })

  it('links only to web and mail addresses', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'See ')

    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Link' })
    const address = within(dialog).getByRole('textbox', { name: 'Web or mail address' })
    await user.type(address, 'javascript:alert(1){Enter}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/web address/)
    await user.clear(address)
    await user.type(address, 'example.org{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toMatch(/^<p>See <a [^>]*href="https:\/\/example\.org"[^>]*>example\.org<\/a><\/p>$/)
  })

  it('switches to plain text with the server\'s conversion, after a warning, and back', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Hello')

    await user.click(within(form).getByRole('button', { name: 'Plain text' }))
    const dialog = await screen.findByRole('dialog', { name: 'Plain text' })
    expect(dialog).toHaveTextContent(/formatting, links and images/)
    await user.click(within(dialog).getByRole('button', { name: 'Switch to plain text' }))

    await waitFor(() => {
      expect(field(form, 'Message')).toHaveValue('Hello')
    })
    expect(plainTextsAsked(fetchMock)).toEqual(['<p>Hello</p>'])
    expect(within(form).queryByRole('toolbar')).not.toBeInTheDocument()
    const save = await savedLast(form, fetchMock)
    expect(save?.fields).toMatchObject({ html: null, text: 'Hello' })

    await user.type(field(form, 'Message'), '\n<b>')
    await user.click(within(form).getByRole('button', { name: 'Rich text' }))
    expect(await body(form)).toHaveTextContent('Hello<b>')
    expect((await savedLast(form, fetchMock))?.fields.html).toBe('<p>Hello</p><p>&lt;b&gt;</p>')
  })

  it('quotes a reply\'s original in HTML, below where the reply is typed', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply' }))
    const form = await composer('Reply')
    const editor = await body(form)
    await waitFor(() => {
      expect(editor).toHaveFocus()
    })
    expect(editor.querySelector('blockquote')).toHaveTextContent('Body of Message 2')

    await user.keyboard('Thanks')
    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toMatch(/^<p>Thanks<\/p><p>sender2@example.org wrote:<\/p><blockquote type="cite"><p>/)
  })

  it('takes pasted images in place as inline parts, uploaded once', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    await user.type(editor, 'Look')

    const image = new File(['png'], 'shot.png', { type: 'image/png' })
    fireEvent.paste(editor, { clipboardData: { files: [image], types: ['Files'], getData: () => '' } })
    const shown = await within(editor).findByRole('img', { name: 'shot.png' })
    expect(shown.getAttribute('src')).toMatch(/^data:image\/png;base64,/)

    const first = await savedLast(form, fetchMock)
    const [contentId] = first?.fields.content_ids ?? []
    expect(contentId).toMatch(/@mailroom$/)
    expect(first?.files).toEqual(['shot.png'])
    expect(first?.fields.html).toContain(`<img src="cid:${contentId ?? ''}" alt="shot.png">`)
    expect(within(form).queryByRole('button', { name: 'Remove shot.png' })).not.toBeInTheDocument()

    await user.type(editor, '!')
    await waitFor(
      () => {
        expect(savesOf(fetchMock)).toHaveLength(2)
      }
    )
    const second = await savedLast(form, fetchMock)
    expect(second?.files).toEqual([])
    expect(second?.fields.content_ids).toEqual([])
    expect(second?.fields.keep).toEqual([{ ref: second?.fields.ref, part: '2', inline: true }])
  })

  it('pastes text copied with a picture of it as the text', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const editor = await body(await compose(user))
    const picture = new File(['png'], 'copied.png', { type: 'image/png' })
    const getData = (type: string) => (type === 'text/html' ? '<p>Copied cells</p>' : 'Copied cells')
    fireEvent.paste(editor, { clipboardData: { files: [picture], types: ['text/html', 'text/plain', 'Files'], getData } })
    await waitFor(() => {
      expect(editor).toHaveTextContent('Copied cells')
    })
    expect(within(editor).queryByRole('img')).not.toBeInTheDocument()
  })

  it('refuses a pasted image over the limits, and places nothing', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ attachmentMaxMb: 1 }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const big = new File([new ArrayBuffer(2 ** 21)], 'big.png', { type: 'image/png' })
    fireEvent.paste(editor, { clipboardData: { files: [big], types: ['Files'], getData: () => '' } })
    expect(await within(form).findByRole('alert')).toHaveTextContent('1 MB')
    expect(within(editor).queryByRole('img')).not.toBeInTheDocument()
  })

  it('stays in rich text when the conversion to plain text fails', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/drafts?convert=text': { status: 502, body: {} } } }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Hello')

    await user.click(within(form).getByRole('button', { name: 'Plain text' }))
    const dialog = await screen.findByRole('dialog', { name: 'Plain text' })
    await user.click(within(dialog).getByRole('button', { name: 'Switch to plain text' }))
    await waitFor(() => {
      expect(within(form).getAllByRole('alert').map((each) => each.textContent)).toContain('Could not switch to plain text.')
    })
    expect(within(form).getByRole('toolbar', { name: 'Formatting' })).toBeInTheDocument()
    expect(await body(form)).toHaveTextContent('Hello')
  })

  it('drops a deleted image\'s part once a save replaced its version, so an undo cannot break saves', async () => {
    const user = userEvent.setup()
    const pic = { part: '2', name: 'pic.png', type: 'image/png', size: 3, content_id: 'pic@m' }
    const draft = fakeDraft(WORK, 41, { html: '<p>Hi<img src="cid:pic@m" alt="pic.png"></p>', text: 'Hi', inline: [pic] })
    const fetchMock = stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    const editor = await body(form)
    await within(editor).findByRole('img', { name: 'pic.png' })

    await user.click(editor)
    await user.keyboard('{Control>}a{/Control}{Backspace}Bye')
    await within(form).findByText('Saved')
    await user.keyboard('{Control>}z{/Control}{Control>}z{/Control}{Control>}z{/Control}!')
    await waitFor(
      () => {
        expect(savesOf(fetchMock).length).toBeGreaterThanOrEqual(2)
      }
    )
    await within(form).findByText('Saved')
    for (const save of savesOf(fetchMock)) {
      expect(save.fields.keep).not.toContainEqual(expect.objectContaining({ ref: draft.ref, inline: true }))
    }
  })

  it('carries a forward\'s inline images, shown from the original', async () => {
    const user = userEvent.setup()
    const fake = state()
    fake.inline = { [firstRef]: [{ part: '4', name: 'logo.png', type: 'image/png', size: 3, content_id: 'logo@x' }] }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Forward' }))
    const form = await composer('Forward')
    const logo = (await body(form)).querySelector('img[src]')
    expect(logo?.getAttribute('src')).toBe(`/api/v1/mail/messages/${encodeURIComponent(firstRef)}/parts/4`)

    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(savesOf(fetchMock)[0]?.fields.keep).toEqual([{ ref: firstRef, part: '4', inline: true }])
  })

  it('restore a saved HTML draft as it was written', async () => {
    const draft = fakeDraft(WORK, 41, { html: '<p>Hi <strong>there</strong></p>', text: 'Hi there' })
    stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const editor = await body(await composer('Draft'))
    expect(editor.querySelector('strong')).toHaveTextContent('there')
  })
})

describe('address suggestions', () => {
  const addressBook = [
    { name: 'Ada Lovelace', address: 'ada@example.org', sent: true },
    { name: '', address: 'adam@example.org', sent: false },
    { name: 'Hal', address: 'hal@example.org', sent: false },
  ]
  const asked = (fetchMock: ReturnType<typeof stubMailApi>) => bodiesTo(fetchMock, '/api/v1/mail/addresses')
  const chips = (form: HTMLElement) => within(within(form).getByRole('list', { name: 'To recipients' })).getAllByRole('listitem')

  it('suggests from the index as the user types, and picks one as a chip from the keyboard', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)

    await user.type(field(form, 'To'), 'ad')
    const list = await within(form).findByRole('listbox', { name: 'Suggested To addresses' })
    const options = await within(list).findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['Ada Lovelaceada@example.org', 'adam@example.org'])
    // Asked once typing paused, with what was typed in the body, never in the URL.
    expect(asked(fetchMock).at(-1)).toEqual({ q: 'ad' })
    expect(fetchMock.mock.calls.every(([path]) => !String(path).includes('?q='))).toBe(true)

    await user.keyboard('{ArrowDown}{Enter}')
    expect(chips(form).map((chip) => chip.textContent)).toEqual(['Ada Lovelace <ada@example.org>'])
    expect(field(form, 'To')).toHaveValue('')

    // One already a chip is not offered again; Tab picks the highlighted one.
    await user.type(field(form, 'To'), 'ad')
    await within(form).findByRole('option', { name: 'adam@example.org' })
    expect(within(form).queryByRole('option', { name: /ada@example.org/ })).not.toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Tab}')
    expect(chips(form)).toHaveLength(2)
    expect(field(form, 'To')).toHaveFocus()

    await user.type(await body(form), 'Hello')
    await within(form).findByText('Saved')
    expect(savesOf(fetchMock).at(-1)?.fields.to).toEqual([
      { name: 'Ada Lovelace', address: 'ada@example.org' },
      { name: '', address: 'adam@example.org' },
    ])
  })

  it('keeps the list while the next answer is on its way, narrowed to what still matches', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ad')
    await within(form).findByRole('option', { name: 'adam@example.org' })
    await user.type(field(form, 'To'), 'am')
    expect(within(form).getAllByRole('option').map((option) => option.textContent)).toEqual(['adam@example.org'])
  })

  it('picks by a click, closes on Escape, and commits what was typed on Enter with none highlighted', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)

    await user.click(within(form).getByRole('button', { name: 'Cc and Bcc' }))
    expect(within(form).getByRole('combobox', { name: 'Cc' })).toHaveFocus()
    await user.type(field(form, 'Cc'), 'lovel')
    await user.click(await within(form).findByRole('option', { name: /ada@example.org/ }))
    expect(within(form).getByRole('list', { name: 'Cc recipients' })).toHaveTextContent('Ada Lovelace <ada@example.org>')
    expect(field(form, 'Cc')).toHaveFocus()

    await user.type(field(form, 'To'), 'hal')
    await within(form).findByRole('option', { name: /hal@example.org/ })
    await user.keyboard('{Escape}')
    expect(within(form).queryByRole('option')).not.toBeInTheDocument()
    expect(await composer()).toBeInTheDocument()
    expect(field(form, 'To')).toHaveValue('hal')

    await user.type(field(form, 'To'), '@else.org{Enter}')
    expect(chips(form).map((chip) => chip.textContent)).toEqual(['hal@else.org'])
  })
})

describe('added recipients', () => {
  const chip = (form: HTMLElement, name: string) => within(form).getByRole('button', { name })
  const listed = (form: HTMLElement, label: string) =>
    within(within(form).getByRole('list', { name: `${label} recipients` }))
      .getAllByRole('listitem')
      .map((item) => item.textContent)
  const transfer = () => {
    const types: string[] = []
    return { types, setData: (type: string) => types.push(type), effectAllowed: 'none', dropEffect: 'none' }
  }

  it('moves one to another field from its menu by keyboard, keeping the focus on it', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ada@example.org, Bob <bob@example.org>{Enter}')

    chip(form, 'Bob <bob@example.org>').focus()
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Actions for bob@example.org' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit', 'Move to Cc', 'Move to Bcc'])
    await user.keyboard('{ArrowDown}{Enter}')

    expect(listed(form, 'To')).toEqual(['ada@example.org'])
    expect(listed(form, 'Cc')).toEqual(['Bob <bob@example.org>'])
    expect(chip(form, 'Bob <bob@example.org>')).toHaveFocus()
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.cc).toEqual([{ name: 'Bob', address: 'bob@example.org' }])
    })
    await expectNoAxeViolations()
  })

  it('keeps one address of a move onto a field that holds it', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'Ada@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Cc and Bcc' }))
    await user.type(field(form, 'Cc'), 'ada@example.org{Enter}')
    await user.click(chip(form, 'Ada@example.org'))
    await user.click(await screen.findByRole('menuitem', { name: 'Move to Cc' }))
    expect(within(form).queryByRole('list', { name: 'To recipients' })).not.toBeInTheDocument()
    expect(listed(form, 'Cc')).toEqual(['ada@example.org'])
  })

  it('edits one as text in its field, name included', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), '"Lovelace, Ada" <ada@example.og>{Enter}')
    await user.click(chip(form, 'Lovelace, Ada <ada@example.og>'))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(field(form, 'To')).toHaveFocus()
    expect(field(form, 'To')).toHaveValue('"Lovelace, Ada" <ada@example.og>')
    await user.keyboard('{ArrowLeft}{Backspace}rg{Enter}')
    expect(listed(form, 'To')).toEqual(['Lovelace, Ada <ada@example.org>'])
  })

  it('drags one to Bcc, shown for the drag and hidden again when it is dropped nowhere', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    const item = () => within(within(form).getByRole('list', { name: 'To recipients' })).getByRole('listitem')

    const dataTransfer = transfer()
    fireEvent.dragStart(item(), { dataTransfer })
    await within(form).findByRole('combobox', { name: 'Bcc' })
    // Its own field does not take it.
    expect(fireEvent.dragOver(field(form, 'To'), { dataTransfer })).toBe(true)
    fireEvent.dragEnd(item(), { dataTransfer })
    expect(within(form).queryByRole('combobox', { name: 'Bcc' })).not.toBeInTheDocument()

    fireEvent.dragStart(item(), { dataTransfer })
    const bcc = await within(form).findByRole('combobox', { name: 'Bcc' })
    expect(fireEvent.dragOver(bcc, { dataTransfer })).toBe(false)
    fireEvent.drop(bcc, { dataTransfer })
    expect(listed(form, 'Bcc')).toEqual(['ada@example.org'])
    expect(within(form).queryByRole('list', { name: 'To recipients' })).not.toBeInTheDocument()
  })
})

describe('sending', () => {
  async function ready(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    await user.type(await body(form), 'Hello')
    return form
  }

  it('saves, then sends that draft, whatever the send mode but off', async () => {
    const user = userEvent.setup()
    const fake = state({ sendModes: { [WORK]: 'drafts' }, sendingPolls: 1 })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(within(form).getByRole('button', { name: 'Sending…' })).toHaveAttribute('aria-disabled', 'true')
    })

    await sentNotice()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
    expect(savesOf(fetchMock)).toHaveLength(1)
    expect(fake.delivered).toHaveLength(1)
    expect(fake.drafts).toEqual([])
    expect(live('polite')).toHaveTextContent('Sent.')
  })

  it('sends typed text once it is an address, and stops when it is not', async () => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'nobody')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(/not an address/)
    expect(fake.delivered).toBeUndefined()

    await user.clear(field(form, 'To'))
    await user.type(field(form, 'To'), 'ada@example.org')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(fake.delivered).toHaveLength(1)
  })

  it('delivers what the form shows, with a save in flight and an edit after it', async () => {
    const user = userEvent.setup()
    const saves = holdFirst(SAVE)
    const fake = state({ hold: saves.hold })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await firstSave(fetchMock)
    await user.type(await body(form), ' world')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    saves.release()
    await sentNotice()
    expect(fake.delivered?.map((each) => each.text)).toEqual(['Hello world'])
  })

  it('stays to report a send pressed while Close waits for a save', async () => {
    const user = userEvent.setup()
    const saves = holdFirst(SAVE)
    const fake = state({ hold: saves.hold, sendingPolls: 2 })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await firstSave(fetchMock)
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    saves.release()
    await waitFor(() => {
      expect(sendsOf(fetchMock)).toHaveLength(1)
    })
    await within(form).findAllByText('Sending…')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await sentNotice()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fake.delivered).toHaveLength(1)
  })

  it('delivers what the form shows when another writer replaced the draft meanwhile', async () => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await within(form).findByText('Saved')
    const [saved] = fake.drafts ?? []
    if (saved === undefined) {
      throw new Error('no draft')
    }
    fake.drafts = [{ ...saved, ref: 'ref-1-Drafts-900', text: 'From an agent' }]

    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText(/changed elsewhere.*press Send again/)
    expect(live('assertive')).toHaveTextContent('changed elsewhere')
    expect(within(form).queryByText(/No such message/)).not.toBeInTheDocument()
    await within(form).findByText('Saving…', { selector: 'span' })
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(fake.delivered?.map((each) => each.text)).toEqual(['Hello'])
  })

  it('delivers what the form shows when a lost answer hid another writer\'s version', async () => {
    const user = userEvent.setup()
    let lost = false
    const fake = state({
      lose: (request) => {
        if (request === SAVE && !lost && fake.drafts?.[0]?.text === 'From an agent') {
          lost = true
          return true
        }
        return false
      },
    })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await within(form).findByText('Saved')
    const [saved] = fake.drafts ?? []
    if (saved === undefined) {
      throw new Error('no draft')
    }
    fake.drafts = [{ ...saved, ref: 'ref-1-Drafts-900', text: 'From an agent' }]

    await user.type(await body(form), ' more')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(fake.delivered?.map((each) => each.text)).toEqual(['Hello more'])
  })

  it('refuses to send a save it cannot find yet, says so, and sends it once it can', async () => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await within(form).findByText('Saved')
    fake.saveWithoutRef = true
    await user.type(await body(form), ' more')
    await user.click(within(form).getByRole('button', { name: 'Send' }))

    const problem = await within(form).findByRole('alert')
    expect(problem).toHaveTextContent('still being saved')
    expect(fake.delivered).toBeUndefined()

    fake.unindexed = []
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(fake.delivered?.map((each) => each.text)).toEqual(['Hello more'])
  })

  it('does not save a first version twice, nor send, before it can find it', async () => {
    const user = userEvent.setup()
    const fake = state({ saveWithoutRef: true })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('still being saved')

    const finds = queriesTo(fetchMock, '/api/v1/mail/drafts/find').length
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/mail/drafts/find').length).toBeGreaterThan(finds)
    })
    expect(await within(form).findByRole('alert')).toHaveTextContent('still being saved')
    expect(savesOf(fetchMock)).toHaveLength(1)
    expect(fake.delivered).toBeUndefined()
  })

  it('refuses early what is over the recipient limit, naming it', async () => {
    const user = userEvent.setup()
    const fake = state({ maxRecipients: 2 })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'a@example.org{Enter}b@example.org{Enter}c@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('At most 2 recipients')
    expect(sendsOf(fetchMock)).toHaveLength(0)

    // Autosave meets the same limit on the server, and says the same rather than something vague.
    await within(form).findByText(/Not saved\..*At most 2 recipients/)
  })

  it('drops the recipient limit from what is wrong once the count is back within it', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ maxRecipients: 2 }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'a@example.org{Enter}b@example.org{Enter}c@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('At most 2 recipients')

    await user.click(within(form).getByRole('button', { name: 'Remove c@example.org' }))
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('needs a recipient', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const send = within(form).getByRole('button', { name: 'Send' })
    await user.click(send)
    expect(await within(form).findByRole('alert')).toHaveTextContent('Name at least one recipient.')
    expect(send).toHaveAccessibleDescription('Name at least one recipient.')
  })

  it('delivers once however often Send is pressed', async () => {
    const user = userEvent.setup()
    const fake = state({ sendingPolls: 1 })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    const send = within(form).getByRole('button', { name: 'Send' })
    await user.dblClick(send)
    await user.click(send)
    await sentNotice()
    expect(fake.delivered).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/send'))).toHaveLength(1)
  })

  it('does not send when the save before it fails', async () => {
    const user = userEvent.setup()
    const fake = state({ refuse: { 'POST /api/v1/mail/drafts': refusal(413, 'too_large') } })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText(/Not saved\..*over its limit/)
    expect(fake.delivered).toBeUndefined()
    expect(within(form).getByRole('button', { name: 'Send' })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('reports what a delivered send could not do', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ sendOutcome: { state: 'sent', filed: false, rejected: ['bo@example.org'] }, filingPolls: 1 }))
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    const notice = await sentNotice(/^Sent\./)
    expect(notice).toHaveTextContent('could not be filed in Sent')
    expect(notice).toHaveTextContent('bo@example.org')
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/^Sent\./, { selector: 'p' })).not.toBeInTheDocument()
  })

  it('words what followed a delivery from its codes, never the server\'s text', async () => {
    const user = userEvent.setup()
    stubMailApi(
      state({
        sendOutcome: {
          state: 'sent',
          notes: ['Server text'],
          note_codes: ['draft_not_removed', 'original_not_marked'],
        },
      }),
    )
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    const notice = await sentNotice(/^Sent\./)
    expect(notice).toHaveTextContent('could not be removed from Drafts')
    expect(notice).toHaveTextContent('could not be marked as answered')
    expect(notice).not.toHaveTextContent('Server text')
    expect(live('polite')).toHaveTextContent('could not be removed from Drafts')
  })

  it('says a failed send was not sent, keeps the draft, and can send again', async () => {
    const user = userEvent.setup()
    const fake = state({ sendOutcome: { state: 'failed', code: 'recipient_refused' } })
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    const failure = await within(form).findByText(/Not sent\. The message stayed in Drafts\./)
    expect(failure).toHaveTextContent('refused the message')
    expect(live('assertive')).toHaveTextContent('Not sent')
    expect(fake.drafts).toHaveLength(1)

    fake.sendOutcome = { state: 'sent' }
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(fake.delivered).toHaveLength(1)
  })

  it('offers the three ways out of an unknown delivery', async () => {
    const user = userEvent.setup()
    const fake = state({ sendOutcome: { state: 'unknown' } })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText("Can't confirm delivery. The message stayed in Drafts.")

    // Keep draft dismisses; a plain Send then brings the question back, it never resends.
    await user.click(within(form).getByRole('button', { name: 'Keep draft' }))
    expect(within(form).queryByText(/Can't confirm/)).not.toBeInTheDocument()
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await within(form).findByText(/Can't confirm/)
    expect(fake.delivered).toBeUndefined()

    // Send anyway says what it risks, and only then confirms.
    await user.click(within(form).getByRole('button', { name: 'Send anyway' }))
    const dialog = await screen.findByRole('dialog', { name: 'Send anyway' })
    expect(dialog).toHaveTextContent('arrive twice')
    fake.sendOutcome = { state: 'sent' }
    await user.click(within(dialog).getByRole('button', { name: 'Send anyway' }))
    await sentNotice()
    expect(fake.delivered).toHaveLength(1)
    const sends = fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/send'))
    expect(sends.map(([, init]) => (init as RequestInit).body)).toEqual(['{}', '{}', '{"confirm_resend":true}'])
  })

  it('opens Sent from the unknown banner, leaving the draft waiting', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ sendOutcome: { state: 'unknown' } }))
    const history = renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    const open = await within(form).findByRole('button', { name: 'Open Sent' })
    await user.click(open)
    await waitFor(() => {
      expect(history.location.search).toContain('folder=Sent')
    })
    await user.click(await screen.findByRole('button', { name: 'Back to draft' }))
    expect(within(await composer()).getByText(/Can't confirm/)).toBeInTheDocument()
  })

  it.each([
    [429, 'rate_limited', /hourly send limit/],
    [429, 'busy', /busy/],
    [409, 'send_disabled', /Sending is off/],
  ])('words a refused send: %s %s', async (status, code, text) => {
    const user = userEvent.setup()
    const fake = state()
    stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(fake.drafts).toHaveLength(1)
    })
    const ref = fake.drafts?.[0]?.ref ?? ''
    fake.refuse = { [`POST /api/v1/mail/drafts/${ref}/send`]: refusal(status, code) }
    await user.click(await screen.findByRole('treeitem', { name: 'Drafts' }))
    await user.click(await screen.findByRole('link', { name: /sender|\(no subject\)/ }))
    const reopened = await composer('Draft')
    await user.click(within(reopened).getByRole('button', { name: 'Send' }))
    expect(await within(reopened).findByText(text)).toBeInTheDocument()
    expect(fake.delivered).toBeUndefined()
  })

  it('recovers a lost save response on the way to sending', async () => {
    const user = userEvent.setup()
    let lost = false
    const fake = state({
      lose: (request) => {
        if (request === 'POST /api/v1/mail/drafts' && !lost) {
          lost = true
          return true
        }
        return false
      },
    })
    const fetchMock = stubMailApi(fake)
    renderMailApp('/mail')
    const form = await ready(user)
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    // Once found, and once more because a found version is not known to hold this form.
    expect(savesOf(fetchMock)).toHaveLength(2)
    expect(fake.delivered).toHaveLength(1)
    expect(fake.drafts).toEqual([])
  })

  describe('held for an Undo', () => {
    const undoing = (seconds: number): UserJson => ({
      username: 'alice',
      is_admin: false,
      time_zone: null,
      mark_read_subfolders: true,
      index_max_age_days: null,
      conversations: true,
      undo_send_seconds: seconds,
    })

    it('closes the composer, and Undo opens the draft again with nothing sent', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 100 })
      const fetchMock = stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(10) })
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send' }))

      const undo = await screen.findByRole('button', { name: 'Undo' })
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
      expect(sendBodies(fetchMock)).toEqual([{ undoable: true }])
      expect(Object.keys(fake.scheduled ?? {})).toHaveLength(1)
      expect(await screen.findByRole('button', { name: /Scheduled.*1 scheduled/ })).toBeInTheDocument()

      await user.click(undo)

      const reopened = await composer('Draft')
      await waitFor(() => {
        expect(within(reopened).getByRole('textbox', { name: 'Message' })).toHaveTextContent('Hello')
      })
      expect(fake.scheduled).toEqual({})
      expect(fake.delivered).toBeUndefined()
      expect(fake.drafts).toHaveLength(1)
      expect(live('polite')).toHaveTextContent('Not sent: the draft is open again.')
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
      // The Scheduled count no longer counts what Undo cancelled.
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /1 scheduled/ })).not.toBeInTheDocument()
      })
      expect(screen.getByRole('button', { name: /^Scheduled/ })).toBeInTheDocument()
    })

    it('is followed to Sent once the worker sends it', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 1 })
      stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(1) })
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      // Shown once the 1 s hold runs out, which started before this wait: the default 1 s races it.
      expect(await screen.findByText('Sending to ada@example.org…', { selector: 'p' })).toBeInTheDocument()

      await sentNotice()
      expect(fake.delivered).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    })

    it('sends once after Undo then Send, and leaves no draft behind', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 100 })
      stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(3) })
      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))
      await user.click(await screen.findByRole('button', { name: 'Undo' }))
      const reopened = await composer('Draft')
      await waitFor(() => {
        expect(within(reopened).getByRole('textbox', { name: 'Message' })).toHaveTextContent('Hello')
      })
      fake.heldPolls = 0

      await user.click(within(reopened).getByRole('button', { name: 'Send' }))

      await screen.findByText('Sent.', { selector: 'p' })
      expect(fake.delivered).toHaveLength(1)
      expect(fake.drafts).toEqual([])
      expect(fake.scheduled).toEqual({})
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })

    it('hands focus back when Undo goes from under it as the hold runs out', async () => {
      const user = userEvent.setup()
      stubMailApi(state({ heldPolls: 100 }))
      renderMailApp('/mail', { user: undoing(1) })
      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))
      const undo = await screen.findByRole('button', { name: 'Undo' })
      act(() => {
        undo.focus()
      })
      expect(undo).toHaveFocus()

      expect(await screen.findByText('Sending to ada@example.org…', { selector: 'p' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
      // Back on what had it before the toast: Compose, where the closed composer left it.
      expect(screen.getByRole('button', { name: 'Compose' })).toHaveFocus()
    })

    it('says when Undo came too late, and still reports the send', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 100 })
      stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(10) })
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      const undo = await screen.findByRole('button', { name: 'Undo' })
      const [id] = Object.keys(fake.scheduled ?? {})
      fake.refuse = { [`DELETE /api/v1/mail/scheduled/${id ?? ''}`]: refusal(409, 'send_started') }

      await user.click(undo)

      expect(await screen.findByText(/Too late to undo/, { selector: 'p' })).toBeInTheDocument()
      expect(document.getElementById(PINNED_ALERT_ID)).toHaveTextContent('Too late to undo')
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })

    it('counts the seconds left in its toast, said once rather than each second', async () => {
      const user = userEvent.setup()
      stubMailApi(state({ heldPolls: 100 }))
      renderMailApp('/mail', { user: undoing(10) })
      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))
      await screen.findByRole('button', { name: 'Undo' })

      const spoken = 'Sending to ada@example.org. You can undo it for 10 seconds.'
      expect(document.getElementById(PINNED_STATUS_ID)).toHaveTextContent(spoken)
      expect(screen.getByRole('button', { name: 'Undo' })).toHaveAccessibleDescription(spoken)
      expect(screen.getByText(/^Sending to ada@example\.org in (10|9) s$/, { selector: 'p' })).toBeInTheDocument()
      expect(await screen.findByText('Sending to ada@example.org in 8 s', { selector: 'p' })).toBeInTheDocument()
      expect(document.getElementById(PINNED_STATUS_ID)).toHaveTextContent(spoken)
      expect(document.getElementById(PINNED_STATUS_ID)).not.toHaveTextContent(/ in \d+ s/)
    })

    it('offers the draft again when the held send failed', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 100 })
      stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(1) })
      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))
      await screen.findByRole('button', { name: 'Undo' })
      for (const held of Object.values(fake.scheduled ?? {})) {
        held.state = 'failed'
        held.code = 'unreachable'
      }

      const open = await screen.findByRole('button', { name: 'Open draft' })
      expect(document.getElementById(PINNED_ALERT_ID)).toHaveTextContent(/^Not sent\./)
      expect(fake.delivered).toBeUndefined()
      await user.click(open)

      const reopened = await composer('Draft')
      await waitFor(() => {
        expect(within(reopened).getByRole('textbox', { name: 'Message' })).toHaveTextContent('Hello')
      })
      expect(screen.queryByRole('button', { name: 'Open draft' })).not.toBeInTheDocument()
    })

    it('keeps an Undo for each send held at once', async () => {
      const user = userEvent.setup()
      const fake = state({ heldPolls: 100 })
      stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(10) })
      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))
      await screen.findByRole('button', { name: 'Undo' })

      await user.click(within(await ready(user)).getByRole('button', { name: 'Send' }))

      await waitFor(() => {
        expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2)
      })
      expect(Object.keys(fake.scheduled ?? {})).toHaveLength(2)
      await user.click(screen.getAllByRole('button', { name: 'Undo' })[0] ?? document.body)
      await composer('Draft')
      expect(Object.keys(fake.scheduled ?? {})).toHaveLength(1)
      expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
    })

    it('sends at once with no Undo time, as before', async () => {
      const user = userEvent.setup()
      const fake = state()
      const fetchMock = stubMailApi(fake)
      renderMailApp('/mail', { user: undoing(0) })
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send' }))
      await sentNotice()
      expect(sendBodies(fetchMock)).toEqual([{}])
      expect(fake.scheduled).toBeUndefined()
    })
  })

  describe('later', () => {
    const schedulesOf = (fetchMock: ReturnType<typeof stubMailApi>) =>
      fetchMock.mock.calls
        .filter(([path]) => String(path).endsWith('/schedule'))
        .map(([, init]) => JSON.parse((init as RequestInit).body as string) as { send_at: string })

    it('schedules the saved draft, lists it under Scheduled, and Edit opens it again', async () => {
      const user = userEvent.setup()
      const fake = state()
      const fetchMock = stubMailApi(fake)
      renderMailApp('/mail')
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send options' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Send later…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Send later' })

      await user.click(within(dialog).getByRole('button', { name: /^Tomorrow morning/ }))

      expect(await screen.findByText(/^Scheduled for /, { selector: 'p' })).toBeInTheDocument()
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
      const [scheduled] = schedulesOf(fetchMock)
      expect(new Date(scheduled?.send_at ?? '').getTime()).toBeGreaterThan(Date.now())
      expect(savesOf(fetchMock)).toHaveLength(1)
      expect(Object.keys(fake.scheduled ?? {})).toHaveLength(1)
      expect(fake.delivered).toBeUndefined()

      await user.click(await screen.findByRole('button', { name: /Scheduled.*1 scheduled/ }))
      const list = await screen.findByRole('dialog', { name: 'Scheduled' })
      expect(within(list).getByText('To ada@example.org, from work')).toBeInTheDocument()
      await user.click(within(list).getByRole('button', { name: 'Edit “(no subject)”' }))

      const reopened = await composer('Draft')
      await waitFor(() => {
        expect(within(reopened).getByRole('textbox', { name: 'Message' })).toHaveTextContent('Hello')
      })
      expect(fake.scheduled).toEqual({})
      expect(fake.drafts).toHaveLength(1)
    })

    it('refuses a time already past, and a cancel from the list leaves the draft', async () => {
      const user = userEvent.setup()
      const fake = state()
      const fetchMock = stubMailApi(fake)
      renderMailApp('/mail')
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send options' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Send later…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Send later' })
      fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2020-01-01' } })
      await user.click(within(dialog).getByRole('button', { name: 'Schedule' }))
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Pick a time that is still to come.')
      expect(schedulesOf(fetchMock)).toEqual([])

      fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2099-01-01' } })
      await user.click(within(dialog).getByRole('button', { name: 'Schedule' }))
      expect(within(dialog).getByRole('alert')).toHaveTextContent('up to a year ahead')
      // On a Monday both presets show: either will do.
      await user.click(within(dialog).getAllByRole('button', { name: /^Monday morning|^Tomorrow morning/ })[0] ?? document.body)
      await screen.findByText(/^Scheduled for /, { selector: 'p' })

      await user.click(await screen.findByRole('button', { name: /Scheduled.*1 scheduled/ }))
      const list = await screen.findByRole('dialog', { name: 'Scheduled' })
      await user.click(within(list).getByRole('button', { name: 'Cancel sending “(no subject)”' }))

      expect(await within(list).findByText('Cancelled. The message stayed in Drafts.')).toBeInTheDocument()
      expect(await within(list).findByText('Nothing is scheduled.')).toBeInTheDocument()
      expect(fake.scheduled).toEqual({})
      expect(fake.drafts).toHaveLength(1)
      expect(fake.delivered).toBeUndefined()
    })

    it('schedules at a time of another zone, saying when that is here', async () => {
      const user = userEvent.setup()
      inTimeZone('Europe/Rome')
      const fetchMock = stubMailApi(state())
      renderMailApp('/mail')
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send options' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Send later…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Send later' })
      expect(within(dialog).getByText('Times are in Europe/Rome.')).toBeInTheDocument()
      const zone = within(dialog).getByLabelText('Time zone')
      expect(zone).toHaveValue('Europe/Rome')
      expect(within(dialog).getByRole('status')).toBeEmptyDOMElement()

      const day = addDays(wallTime(new Date(), 'Asia/Tokyo').date, 2)
      fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: day } })
      fireEvent.change(within(dialog).getByLabelText('Time'), { target: { value: '09:00' } })
      await user.selectOptions(zone, 'Asia/Tokyo')
      expect(within(dialog).getByText('The times below are in Europe/Rome, but for the one you pick.')).toBeInTheDocument()
      // Tokyo is nine hours ahead of UTC all year.
      const at = `${day}T00:00:00.000Z`
      expect(within(dialog).getByRole('status')).toHaveTextContent(`That is ${formatDateTime('en', at, 'Europe/Rome')} for you.`)
      await user.click(within(dialog).getByRole('button', { name: 'Schedule' }))

      await screen.findByText(/^Scheduled for /, { selector: 'p' })
      expect(schedulesOf(fetchMock)).toEqual([{ send_at: at }])
    })

    it('moves a held send to another time from the list', async () => {
      const user = userEvent.setup()
      const fake = state()
      stubMailApi(fake)
      renderMailApp('/mail')
      const form = await ready(user)
      await user.click(within(form).getByRole('button', { name: 'Send options' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Send later…' }))
      const later = await screen.findByRole('dialog', { name: 'Send later' })
      await user.click(within(later).getAllByRole('button', { name: /^Monday morning|^Tomorrow morning/ })[0] ?? document.body)
      await screen.findByText(/^Scheduled for /, { selector: 'p' })
      const [held] = Object.values(fake.scheduled ?? {})
      const before = held?.send_at

      await user.click(await screen.findByRole('button', { name: /Scheduled.*1 scheduled/ }))
      const list = await screen.findByRole('dialog', { name: 'Scheduled' })
      await user.click(within(list).getByRole('button', { name: 'Change when “(no subject)” is sent' }))
      const picker = await screen.findByRole('dialog', { name: 'Send at another time' })
      const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
      fireEvent.change(within(picker).getByLabelText('Date'), { target: { value: day } })
      fireEvent.change(within(picker).getByLabelText('Time'), { target: { value: '09:00' } })
      await user.selectOptions(within(picker).getByLabelText('Time zone'), 'Asia/Tokyo')
      await user.click(within(picker).getByRole('button', { name: 'Send then' }))

      expect(await within(list).findByText(/^It now sends /)).toBeInTheDocument()
      const [moved] = Object.values(fake.scheduled ?? {})
      expect(moved?.send_at).not.toBe(before)
      expect(moved?.send_at).toBe(`${day}T00:00:00.000Z`)
      expect(fake.delivered).toBeUndefined()
    })
  })
})
