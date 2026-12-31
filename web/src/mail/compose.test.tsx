import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { body, compose, composer, field, first, firstLink, firstRef, firstSave, holdFirst, live, pass, SAVE, sentNotice, state, userOnFakeClock } from '@/test/compose.ts'
import { bodiesTo, fakeDraft, HOME, messageView, refusal, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { openMessageMenu, renderMailApp } from '@/test/mail-app.tsx'

afterEach(() => {
  vi.useRealTimers()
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
    expect(save?.fields.html).toBe('<p style="margin: 0px;">Hello</p>')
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
    expect(savesOf(fetchMock).map((save) => save.fields.html)).toEqual(['<p style="margin: 0px;">Keep me</p>'])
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
    const user = userOnFakeClock()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'x')
    await user.clear(await body(form))
    await user.click(within(form).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('form')).not.toBeInTheDocument()
    })
    await pass(2_300)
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
    expect(savesOf(fetchMock)[0]?.fields.html).toBe('<p style="margin: 0px;">Bye</p>')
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
    const user = userOnFakeClock()
    const fetchMock = stubMailApi(state({ autosave: false }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'a')
    await within(form).findByText(/saved only when you ask/)
    await user.type(await body(form), 'b')
    const save = await within(form).findByRole('button', { name: 'Save draft' })
    await pass(2_500)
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
