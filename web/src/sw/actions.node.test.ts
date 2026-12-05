import { describe, expect, it, vi } from 'vitest'

import {
  actionRequest,
  chosenActions,
  failureNotification,
  mailAction,
  messageOf,
  runAction,
  type ActedMessage,
  type FailureReason,
  type MailAction,
} from './actions.ts'
import { PUSH_STRINGS } from './notifications.ts'

const message: ActedMessage = { account: 3, folder: 'INBOX', ref: '3:[Gmail]/All Mail:7:42' }

/** An answer of the API's, its refusal as `{detail}`. */
const answer = (status: number, detail?: unknown): Response =>
  new Response(JSON.stringify(detail === undefined ? { results: [] } : { detail }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe("a notification's buttons", () => {
  it('archives through the organize route, from the folder it was shown in, with the cookie', () => {
    expect(actionRequest('archive', message)).toEqual({
      path: '/api/v1/mail/messages/archive',
      init: {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refs: [message.ref], source_folder: 'INBOX' }),
      },
    })
  })

  it('marks read through the flag route', () => {
    const { path, init } = actionRequest('read', message)
    expect(path).toBe('/api/v1/mail/messages/flag')
    expect(JSON.parse(init.body as string)).toEqual({ refs: [message.ref], seen: true })
    expect(init.credentials).toBe('same-origin')
  })

  it.each<[MailAction, string, Record<string, unknown>]>([
    ['handled', 'flag', { refs: [message.ref], handled: true }],
    ['star', 'flag', { refs: [message.ref], flagged: true }],
    ['trash', 'trash', { refs: [message.ref], source_folder: 'INBOX' }],
  ])('does %s through the %s route', (action, route, body) => {
    const { path, init } = actionRequest(action, message)
    expect(path).toBe(`/api/v1/mail/messages/${route}`)
    expect(JSON.parse(init.body as string)).toEqual(body)
  })

  it('offers the buttons the payload names, in order, two at most; Archive and Mark read for none named', () => {
    expect(chosenActions({ actions: ['trash', 'handled'] })).toEqual(['trash', 'handled'])
    expect(chosenActions({ actions: ['star', 'nope', 'star', 3, 'read', 'archive'] })).toEqual(['star', 'read'])
    expect(chosenActions({ actions: [] })).toEqual([])
    expect(chosenActions({})).toEqual(['archive', 'read'])
    expect(chosenActions({ actions: 'trash' })).toEqual(['archive', 'read'])
  })

  it("knows only its own buttons and the message a notification's data names", () => {
    expect(mailAction('archive')).toBe('archive')
    expect(mailAction('read')).toBe('read')
    expect(mailAction('')).toBeNull()
    expect(mailAction('trash')).toBe('trash')
    expect(mailAction('delete')).toBeNull()
    expect(messageOf({ url: '/mail', message })).toEqual(message)
    for (const data of [null, undefined, 'x', { url: '/mail' }, { message: { account: '3', folder: 'INBOX', ref: 'r' } }]) {
      expect(messageOf(data)).toBeNull()
    }
  })
})

describe('what an action comes to', () => {
  it('is done on a 2xx', async () => {
    const fetcher = vi.fn(() => Promise.resolve(answer(200)))
    await expect(runAction('read', message, fetcher)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledWith('/api/v1/mail/messages/flag', expect.objectContaining({ method: 'POST' }))
  })

  it.each<[MailAction, number, unknown, FailureReason]>([
    ['archive', 401, 'Not authenticated', 'signedOut'],
    ['read', 401, 'Not authenticated', 'signedOut'],
    ['archive', 404, 'Account not found', 'gone'],
    ['archive', 404, { code: 'not_found', message: 'No such message or part.' }, 'gone'],
    ['read', 409, { code: 'stale_reference', message: 'out of date' }, 'gone'],
    ['archive', 409, { code: 'auth_failed', message: 'rejected' }, 'account'],
    ['read', 409, { code: 'password_missing', message: 'no password' }, 'account'],
    ['archive', 502, { code: 'unsupported', message: 'Account 3 has no Archive folder.' }, 'noArchive'],
    ['read', 502, { code: 'unsupported', message: 'x' }, 'server'],
    ['trash', 502, { code: 'unsupported', message: 'x' }, 'noTrash'],
    ['handled', 502, { code: 'unsupported', message: 'x' }, 'noHandled'],
    ['star', 409, { code: 'stale_reference', message: 'x' }, 'gone'],
    ['archive', 502, { code: 'unreachable', message: 'x' }, 'server'],
    ['read', 403, 'Cross-site request refused', 'server'],
    ['archive', 500, undefined, 'server'],
  ])('%s answered %i %j fails: %s', async (action, status, detail, reason) => {
    const response =
      detail === undefined ? new Response('Internal Server Error', { status }) : answer(status, detail)
    await expect(runAction(action, message, () => Promise.resolve(response))).resolves.toBe(reason)
  })

  it('fails as offline when the request does not go', async () => {
    await expect(runAction('archive', message, () => Promise.reject(new TypeError('Failed to fetch')))).resolves.toBe('offline')
  })
})

describe("a failure's notification", () => {
  const look = { strings: PUSH_STRINGS.en, icon: '/icon-192.png', tag: 'mailroom:3:INBOX:7:42', url: '/mail?account=3&folder=INBOX&message=x' }

  it('says what could not be done and why, replacing the notification and opening the message', () => {
    expect(failureNotification('archive', 'signedOut', look)).toEqual({
      title: "Couldn't archive the message",
      options: {
        body: "You're signed out of Mailroom. Sign in again.",
        icon: '/icon-192.png',
        badge: '/badge-96.png',
        tag: 'mailroom:3:INBOX:7:42',
        data: { url: look.url },
      },
    })
    expect(failureNotification('read', 'gone', look)).toMatchObject({
      title: "Couldn't mark the message as read",
      options: { body: 'The message is no longer there.' },
    })
    expect(failureNotification('archive', 'offline', { ...look, tag: '' }).options.tag).toBeUndefined()
  })

  it('words every reason in both languages', () => {
    const reasons: FailureReason[] = ['signedOut', 'gone', 'account', 'noArchive', 'noTrash', 'noHandled', 'offline', 'server']
    for (const strings of [PUSH_STRINGS.en, PUSH_STRINGS.it]) {
      const bodies = reasons.map((reason) => failureNotification('read', reason, { ...look, strings }).options.body)
      expect(new Set(bodies).size).toBe(reasons.length)
      expect(bodies.every((body) => typeof body === 'string' && body !== '')).toBe(true)
    }
    expect(failureNotification('archive', 'server', { ...look, strings: PUSH_STRINGS.it }).title).toBe('Impossibile archiviare il messaggio')
    const actions: MailAction[] = ['archive', 'read', 'handled', 'star', 'trash']
    for (const strings of [PUSH_STRINGS.en, PUSH_STRINGS.it]) {
      const titles = actions.map((action) => failureNotification(action, 'server', { ...look, strings }).title)
      expect(new Set(titles).size).toBe(actions.length)
    }
  })
})
