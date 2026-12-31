import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UserJson } from '@/api/auth.ts'
import { formatDateTime } from '@/lib/format.ts'
import { state, composer, compose, sentNotice, field, body, live, holdFirst, SAVE, firstSave, sendsOf, sendBodies } from '@/test/compose.ts'
import { queriesTo, refusal, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'
import { inTimeZone } from '@/test/time-zone.ts'

import { addDays, wallTime } from './send-later.ts'
import { PINNED_ALERT_ID, PINNED_STATUS_ID } from './toast.tsx'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sending', () => {
  async function ready(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    const form = await compose(user)
    // The editor first: while it loads, what is typed before it would be saved on its own.
    const editor = await body(form)
    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    await user.type(editor, 'Hello')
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

  it('asks before sending what mentions an attachment and has none', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'The report is attached')
    const send = within(form).getByRole('button', { name: 'Send' })
    // What stops the send comes first.
    await user.click(send)
    expect(within(form).getByText('Name at least one recipient.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Nothing attached' })).not.toBeInTheDocument()

    await user.type(field(form, 'To'), 'bob@example.org')
    await user.click(send)
    const asked = await screen.findByRole('dialog', { name: 'Nothing attached' })
    expect(asked).toHaveTextContent('You wrote “attached”')
    await user.click(within(asked).getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('dialog', { name: 'Nothing attached' })).not.toBeInTheDocument()

    await user.click(within(form).getByRole('button', { name: 'Send options' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Send later…' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Nothing attached' })).getByRole('button', { name: 'Send without' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Send later' })).getByRole('button', { name: 'Cancel' }))
    expect(sendsOf(fetchMock)).toHaveLength(0)

    await user.click(send)
    await user.click(within(await screen.findByRole('dialog', { name: 'Nothing attached' })).getByRole('button', { name: 'Send without' }))
    await sentNotice()
    expect(sendsOf(fetchMock)).toHaveLength(1)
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
