import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ScheduledSend, SendResult } from '@/api/mail.ts'
import { body, composer, field, inbox, live, pass, SAVE, sendsOf, sentNotice, state, userOnFakeClock } from '@/test/compose.ts'
import { bodiesTo, fakeDraft, type FakeMailState, messageItem, messageView, refusal, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

  it.each([
    ['open in rich text without a word when all of it is kept', '<div>Hello <b>there</b></div>', false, false],
    ['warn when a save leaves some of them out', '<p>Hello <b>there</b></p>', true, true],
    ['warn when the editor would', '<p style="letter-spacing: 3px">Hello <b>there</b></p>', false, true],
  ])('written elsewhere in HTML %s', async (_name, html, lossy, warned) => {
    stubMailApi(withDraft({ html, lossy, compose_id: null }))
    renderMailApp(`/mail?folder=Drafts&compose=${draft.ref}`)
    const form = await composer('Draft')
    expect((await body(form)).querySelector('strong')).toHaveTextContent('there')
    expect(within(form).queryAllByText(/written elsewhere\. If you change it here/)).toHaveLength(warned ? 1 : 0)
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
      const user = userOnFakeClock()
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
      await pass(2_500)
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
      const user = userOnFakeClock()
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
      await pass(2_500)
      expect(savesOf(fetchMock)).toEqual([])
      expect(fake.delivered).toHaveLength(1)
    })

    it('make no new draft after a lost Send whose retry says delivery is unknown', async () => {
      const user = userOnFakeClock()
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
      await pass(2_500)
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
