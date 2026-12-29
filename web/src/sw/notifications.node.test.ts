import { describe, expect, it } from 'vitest'

import {
  afterClear,
  clearedTags,
  notificationFor,
  parsePayload,
  payloadAccount,
  payloadPlace,
  pickWindow,
  PUSH_STRINGS,
  strictUserVisibleOnly,
  suppression,
  type Look,
  type WindowLike,
  withAccount,
  withPreview,
} from './notifications.ts'

const look: Look = { strings: PUSH_STRINGS.en, icon: '/icon-192.png', staging: false }
const url = '/mail?account=3&folder=INBOX&message=3%3AINBOX%3A7%3A42'

/** A payload as the server sends it (`backend/mailroom/push/payload.py`). */
const raw = (fields: Record<string, unknown>): string =>
  JSON.stringify({ kind: 'new_mail', title: '', body: '', tag: null, url: null, hidden: false, data: {}, ...fields })

describe('what a push shows', () => {
  it('shows new mail as its sender and subject, tagged and opening its message', () => {
    const payload = parsePayload(raw({ title: 'Ann', body: 'Quarterly report', tag: 'mailroom:3:INBOX:7:42', url }))
    expect(notificationFor(payload, look)).toEqual({
      title: 'Ann',
      options: { body: 'Quarterly report', icon: '/icon-192.png', badge: '/badge-96.png', tag: 'mailroom:3:INBOX:7:42', data: { url } },
    })
    const blank = notificationFor(parsePayload(raw({ url })), look)
    expect([blank.title, blank.options.body]).toEqual(['(unknown sender)', '(no subject)'])
  })

  it("shows the message's preview under its subject, when it has one", () => {
    const payload = parsePayload(raw({ title: 'Ann', body: 'Quarterly report', url, data: { preview: '  Numbers attached. ' } }))
    expect(notificationFor(payload, look).options.body).toBe('Quarterly report\nNumbers attached.')
    const blank = parsePayload(raw({ url, data: { preview: 'Hi' } }))
    expect(notificationFor(blank, look).options.body).toBe('(no subject)\nHi')
    expect(withPreview('Plans', '   ')).toBe('Plans')
  })

  it('names the account before the title, when the server tells it', () => {
    const data = { account: 3, folder: 'INBOX', account_name: 'Work', account_colour: 'teal' }
    const mail = parsePayload(raw({ title: 'Ann', body: 'Quarterly report', url, data }))
    expect(payloadAccount(mail)).toEqual({ name: 'Work', colour: 'teal' })
    expect(notificationFor(mail, look).title).toBe('Work · Ann')
    const summary = notificationFor(parsePayload(raw({ kind: 'new_mail_summary', url, data: { ...data, count: 7 } })), look)
    expect([summary.title, summary.options.body]).toEqual(['Work · 7 new messages', 'Inbox'])
    expect(payloadAccount(parsePayload(raw({ hidden: true, url, data })))).toBeNull()
    expect(payloadAccount(parsePayload(raw({ url })))).toBeNull()
  })

  it("cuts a long account's name, leaving room for the sender", () => {
    expect(withAccount('Ann', 'Sixteen letters!')).toBe('Sixteen letters! · Ann')
    expect(withAccount('Ann', 'ada.lovelace@example.org')).toBe('ada.lovelace@ex… · Ann')
    expect(withAccount('Ann', 'Mathematics and engines')).toBe('Mathematics and… · Ann')
    // Never within an emoji's two halves.
    expect(withAccount('Ann', '📬'.repeat(17))).toBe(`${'📬'.repeat(15)}… · Ann`)
    expect(withAccount('Ann', null)).toBe('Ann')
  })

  it('offers Archive and Mark read on new mail, acting on its ref where it is shown', () => {
    const data = { account: 3, folder: 'INBOX', ref: '3:[Gmail]/All Mail:7:42', sender: 'Ann', address: 'ann@example.com', subject: 'Quarterly report' }
    const payload = parsePayload(raw({ title: 'Ann', body: 'Quarterly report', tag: 't', url, data }))
    expect(notificationFor(payload, look).options).toEqual({
      body: 'Quarterly report',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: 't',
      actions: [
        { action: 'archive', title: 'Archive' },
        { action: 'read', title: 'Mark read' },
      ],
      data: { url, message: { account: 3, folder: 'INBOX', ref: '3:[Gmail]/All Mail:7:42' } },
    })
    expect(notificationFor(payload, { ...look, strings: PUSH_STRINGS.it }).options.actions?.map((each) => each.title)).toEqual([
      'Archivia',
      'Segna come letto',
    ])
  })

  it('offers the buttons the user chose, or none', () => {
    const data = { account: 3, folder: 'INBOX', ref: '3:INBOX:7:42' }
    const chosen = parsePayload(raw({ title: 'Ann', url, data: { ...data, actions: ['handled', 'trash'] } }))
    expect(notificationFor(chosen, look).options.actions).toEqual([
      { action: 'handled', title: 'Handled' },
      { action: 'trash', title: 'Trash' },
    ])
    const none = notificationFor(parsePayload(raw({ title: 'Ann', url, data: { ...data, actions: [] } })), look)
    expect(none.options.actions).toBeUndefined()
    expect(none.options.data.message).toEqual(data)
  })

  it('offers no buttons on hidden new mail, a summary, a test, or a payload naming no message', () => {
    const data = { account: 3, folder: 'INBOX', ref: '3:INBOX:7:42', count: 7 }
    for (const fields of [
      { hidden: true, data, url },
      { kind: 'new_mail_summary', data, url: '/mail?account=3&folder=INBOX' },
      { kind: 'test', data, url: '/' },
      { data: { account: 3, folder: 'INBOX' }, url },
      { data: { account: '3', folder: 'INBOX', ref: '3:INBOX:7:42' }, url },
    ]) {
      const { options } = notificationFor(parsePayload(raw(fields)), look)
      expect(options.actions).toBeUndefined()
      expect(options.data.message).toBeUndefined()
    }
  })

  it("says only that mail came for a device that hides content, whatever the payload holds", () => {
    const hidden = parsePayload(raw({ hidden: true, title: 'Ann', body: 'Quarterly report', tag: 't', url }))
    expect(notificationFor(hidden, look)).toEqual({
      title: 'New message',
      options: { body: '', icon: '/icon-192.png', badge: '/badge-96.png', tag: 't', data: { url } },
    })
    const summary = parsePayload(raw({ kind: 'new_mail_summary', hidden: true, url: '/mail?account=3&folder=INBOX' }))
    expect(notificationFor(summary, look).title).toBe('New messages')
  })

  it('sums up more new mail with the count and the folder, INBOX in the language', () => {
    const summary = (folder: string): string =>
      raw({ kind: 'new_mail_summary', title: '7 new messages', data: { account: 3, folder, count: 7 }, url: '/mail?account=3&folder=x' })
    expect(notificationFor(parsePayload(summary('INBOX')), look).title).toBe('7 new messages in Inbox')
    expect(notificationFor(parsePayload(summary('Lists/Work')), look).title).toBe('7 new messages in Lists/Work')
    const italian = { ...look, strings: PUSH_STRINGS.it }
    expect(notificationFor(parsePayload(summary('INBOX')), italian).title).toBe('7 nuovi messaggi in Posta in arrivo')
  })

  it("words the test push itself, staging's with its name and icon", () => {
    const test = parsePayload(JSON.stringify({ kind: 'test', title: 'Mailroom', body: 'x', tag: 'test', url: '/' }))
    expect(notificationFor(test, look)).toMatchObject({ title: 'Mailroom', options: { body: 'Notifications reach this device.', tag: 'test' } })
    const staging = notificationFor(test, { ...look, icon: '/icon-staging-192.png', staging: true })
    expect(staging).toMatchObject({ title: 'Mailroom staging', options: { icon: '/icon-staging-192.png' } })
  })

  it.each([null, '', 'not json', '[]', '{"kind": "unknown"}', '{"kind": 3, "url": "https://elsewhere.example/"}'])(
    'shows something for an unexpected payload (%s), opening the app',
    (text) => {
      expect(notificationFor(parsePayload(text), look)).toEqual({
        title: 'Mailroom',
        options: { body: 'Something new in Mailroom', icon: '/icon-192.png', badge: '/badge-96.png', data: { url: '/' } },
      })
    },
  )

  it("opens only the app's own pages", () => {
    for (const elsewhere of ['https://elsewhere.example/', '//elsewhere.example/', '/\\elsewhere.example', 'mail', '/\t/elsewhere.example', '/\n/elsewhere.example', '/\r\n/elsewhere.example']) {
      expect(parsePayload(raw({ url: elsewhere })).url).toBeNull()
    }
    expect(parsePayload(raw({ url: '/mail?account=3&folder=INBOX#top' })).url).toBe('/mail?account=3&folder=INBOX#top')
  })
})

describe('whether a push is shown while a window shows its folder', () => {
  const place = payloadPlace(parsePayload(raw({ url })))

  it("reads the folder from the payload's page, a hidden one's too", () => {
    expect(place).toEqual({ account: 3, folder: 'INBOX' })
    expect(payloadPlace(parsePayload(raw({ hidden: true, url: '/mail?account=3&folder=Archive' })))).toEqual({ account: 3, folder: 'Archive' })
    expect(payloadPlace(parsePayload(raw({ url: '/mail?account=3' })))).toBeNull()
    expect(payloadPlace(parsePayload(raw({ kind: 'test', url: '/mail?account=3&folder=INBOX' })))).toBeNull()
  })

  it('skips it where a focused window shows the folder, INBOX in any case', () => {
    expect(suppression(place, [{ account: 3, folder: 'inbox' }], false)).toBe('skip')
    expect(suppression(place, [null, { account: 3, folder: 'Archive' }, { account: 4, folder: 'INBOX' }], false)).toBe('show')
    expect(suppression(place, [], false)).toBe('show')
    expect(suppression(null, [{ account: 3, folder: 'INBOX' }], false)).toBe('show')
  })

  it('flashes it instead where the browser counts a push that shows nothing (WebKit)', () => {
    expect(suppression(place, [{ account: 3, folder: 'INBOX' }], true)).toBe('flash')
    expect(suppression(place, [], true)).toBe('show')
  })

  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', true],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1', true],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', true],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', false],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', false],
    ['Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0', false],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', false],
  ])('tells WebKit apart: %s', (userAgent, strict) => {
    expect(strictUserVisibleOnly(userAgent)).toBe(strict)
  })
})

describe('where a click goes', () => {
  const origin = 'https://mailroom.example'
  const window = (path: string, fields: Partial<WindowLike> = {}): WindowLike => ({
    url: `${origin}${path}`,
    focused: false,
    visibilityState: 'hidden',
    ...fields,
  })

  it("picks the app's focused window, else a visible one, else any; none: a new one", () => {
    const hidden = window('/mail')
    const visible = window('/profile', { visibilityState: 'visible' })
    const focused = window('/filters', { focused: true, visibilityState: 'visible' })
    expect(pickWindow([hidden, visible, focused], origin)).toBe(focused)
    expect(pickWindow([hidden, visible], origin)).toBe(visible)
    expect(pickWindow([hidden], origin)).toBe(hidden)
    expect(pickWindow([], origin)).toBeNull()
    expect(pickWindow([{ ...focused, url: 'https://elsewhere.example/' }], origin)).toBeNull()
    // A tab showing an API answer (an attachment opened on its own) cannot open a page.
    for (const path of ['/api/v1/mail/attachment', '/mcp', '/oauth/authorize', '/assets/index.js']) {
      expect(pickWindow([window(path, { focused: true })], origin)).toBeNull()
    }
    expect(pickWindow([window('/api/v1/x', { focused: true }), hidden], origin)).toBe(hidden)
  })
})

describe('a clear push', () => {
  it("names the app's own notifications to close, nothing for another payload", () => {
    const clear = parsePayload(JSON.stringify({ kind: 'clear', title: '', body: '', data: { tags: ['mailroom:3:INBOX:7:42', 'other', 7] } }))
    expect(clearedTags(clear)).toEqual(['mailroom:3:INBOX:7:42'])
    expect(clearedTags(parsePayload(raw({ data: { tags: ['mailroom:x'] } })))).toEqual([])
    expect(clearedTags(parsePayload(JSON.stringify({ kind: 'clear', data: { tags: 'mailroom:x' } })))).toEqual([])
  })

  it('shows something only when nothing else does, and on WebKit even with a window visible', () => {
    expect(afterClear(1, false, false)).toBe('done')
    expect(afterClear(2, false, true)).toBe('done')
    expect(afterClear(0, true, false)).toBe('done')
    expect(afterClear(0, true, true)).toBe('flash')
    expect(afterClear(0, false, false)).toBe('flash')
  })
})
