import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { body, compose, composer, field, firstRef, firstSave, pass, SAVE, sendsOf, state, userOnFakeClock } from '@/test/compose.ts'
import { fakeDraft, HOME, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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
    const user = userOnFakeClock()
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
    await pass(300)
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
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe('<p style="margin: 0px;"><br></p><div data-mailroom-signature=""><p>Me, <strong>at work</strong></p></div>')
    })
  })

  it('stay whole when the editor cannot hold them, shown in a frame without scripts and saved as they are', async () => {
    const user = userEvent.setup()
    const card = '<dl><dt style="color:#c00">Me </dt><dd>Acme</dd></dl>'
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
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe(`<p style="margin: 0px;"><br></p>${kept}`)
    })
  })

  it('opened again in a draft stay whole, and are swapped with From', async () => {
    const user = userEvent.setup()
    const card = '<dl><dt>Me <img src="cid:logo@mailroom" alt=""></dt></dl>'
    const rich = { id: 4, name: 'Card', html: '<dl><dt>Me</dt></dl>', text: 'Me', default: true }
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
    const user = userOnFakeClock()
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
    await pass(2_300)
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
      expect(savesOf(fetchMock).at(-1)?.fields.html).toBe('<p style="margin: 0px;"><br></p><div data-mailroom-signature=""><p>M.</p></div>')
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
    const text = await within(form).findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    const picker = within(form).getByRole('combobox', { name: 'Signature' })
    expect(picker).toHaveDisplayValue('Short')
    text.setSelectionRange(2, 2)
    await user.selectOptions(picker, 'Full')
    expect(text).toHaveValue('Hi\n\n-- \nMe, at work')
    // Where the user was writing, not below the signature.
    expect(text.selectionStart).toBe(2)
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
