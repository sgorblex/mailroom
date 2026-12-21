import { describe, expect, it } from 'vitest'

import { messageRef } from '@/test/message-ref.ts'

import { overlaid, parseQueue, queuedAction, queuedAnswer, queuedChange, queueEffect, refPlace, waitingRefs, type QueuedAction } from './queue.ts'

const a = messageRef(3, 'INBOX', 1)
const b = messageRef(3, 'INBOX', 2)
const c = messageRef(4, 'Archivé', 9)

/** An organize route's action on `body.refs`. */
const action = (route: QueuedAction['route'], body: { refs: string[] } & QueuedAction['body'], id: string = route): QueuedAction => ({
  id,
  at: 1,
  route,
  path: `/api/v1/mail/messages/${route}`,
  body,
  refs: body.refs,
})

describe('the queue of actions done offline', () => {
  it('takes the mail actions only: organize and tag routes, a message’s snooze and mute', () => {
    expect(queuedChange('/api/v1/mail/messages/trash')).toEqual({ route: 'trash', ref: null })
    expect(queuedChange('/api/v1/mail/messages/tag')).toEqual({ route: 'tag', ref: null })
    expect(queuedChange(`/api/v1/mail/messages/${encodeURIComponent(c)}/snooze`)).toEqual({ route: 'snooze', ref: c })
    expect(queuedChange(`/api/v1/mail/messages/${a}/mute`)).toEqual({ route: 'mute', ref: a })
    expect(queuedChange('/api/v1/mail/messages/move-to-account')).toBeNull()
    expect(queuedChange(`/api/v1/mail/messages/${a}/invite`)).toBeNull()
    expect(queuedChange('/api/v1/mail/sends')).toBeNull()
  })

  it('reads an action from its request, or nothing it cannot read', () => {
    expect(queuedAction('/api/v1/mail/messages/trash', JSON.stringify({ refs: [a] }), 'i', 5)).toEqual({ ...action('trash', { refs: [a] }, 'i'), at: 5 })
    expect(queuedAction(`/api/v1/mail/messages/${a}/mute`, '', 'm', 1)).toMatchObject({ route: 'mute', body: null, refs: [a] })
    expect(queuedAction('/api/v1/mail/messages/trash', JSON.stringify({ refs: [] }), 'i', 1)).toBeNull()
    expect(queuedAction('/api/v1/mail/messages/trash', 'not json', 'i', 1)).toBeNull()
  })

  it('reads where a ref says its message is, folders of any name', () => {
    expect(refPlace(c)).toEqual({ account: 4, folder: 'Archivé' })
    expect(refPlace('not a ref')).toBeNull()
  })

  it('answers an action as done, one group per account and folder, with the flags it sets', () => {
    const answer = queuedAnswer(action('flag', { refs: [a, b, c], seen: true })) as { results: unknown[] }
    expect(answer.results).toMatchObject([
      { account: 3, folder: 'INBOX', ok: true, count: 2, new_refs: null, flags: [{ ref: a, seen: true, flagged: null }, { ref: b }] },
      { account: 4, folder: 'Archivé', ok: true, count: 1 },
    ])
    expect(queuedAnswer(action('trash', { refs: [a] }))).toMatchObject({ results: [{ count: 1, flags: [] }] })
  })

  it('answers a snooze and a mute for their message, with no id of the server’s', () => {
    const snooze: QueuedAction = { id: 's', at: 1, route: 'snooze', path: `/api/v1/mail/messages/${a}/snooze`, body: { until: '2027-01-01T08:00:00.000Z' }, refs: [a] }
    expect(queuedAnswer(snooze)).toEqual({ snooze_id: 'queued-s', account: 3, subject: '', sender: null, folder: 'INBOX', until: '2027-01-01T08:00:00.000Z', code: null })
    expect(queuedAnswer({ ...snooze, route: 'mute', body: null })).toMatchObject({ id: 0, account_id: 3 })
  })

  it('keeps only what reads as an action', () => {
    expect(parseQueue([action('trash', { refs: [a] }), { id: 'x', at: 1, path: '/api/v1/mail/sends', body: null, refs: [a] }, { id: 'y' }])).toEqual([action('trash', { refs: [a] })])
    expect(parseQueue(null)).toEqual([])
  })

  it('lays what waits over a kept list: moved rows gone, the last flags set', () => {
    const effect = queueEffect([action('flag', { refs: [b], seen: true, flagged: true }, '1'), action('trash', { refs: [a] }, '2'), action('flag', { refs: [b], flagged: false }, '3')])
    const flags = { seen: false, flagged: false, handled: false, answered: false, forwarded: false, draft: false }
    const list = { messages: [{ ref: a, flags }, { ref: b, flags }], next_cursor: null }
    expect(overlaid(list, effect)).toEqual({ messages: [{ ref: b, flags: { ...flags, seen: true, flagged: false } }], next_cursor: null })
    expect(overlaid({ ref: b, flags, subject: 'Hi' }, effect)).toEqual({ ref: b, flags: { ...flags, seen: true, flagged: false }, subject: 'Hi' })
    expect(waitingRefs([action('trash', { refs: [a] })])).toEqual(new Set([a]))
  })

  it('lays tags added and taken off, and a snooze, over a kept list', () => {
    const effect = queueEffect([action('tag', { refs: [b], add: [5, 6], remove: [1] }, '1'), action('tag', { refs: [b], remove: [6] }, '2'), { ...action('trash', { refs: [a] }), route: 'snooze' }])
    expect(overlaid({ messages: [{ ref: a, tags: [] }, { ref: b, tags: [1, 2] }] }, effect)).toEqual({ messages: [{ ref: b, tags: [2, 5] }] })
  })

  it('takes a conversation’s row away once every message of it moved, and marks it read, its conversation beside it', () => {
    const flags = { seen: false, flagged: false, handled: false }
    const page = (refs: string[][]): object => ({
      messages: refs.map((each) => ({ ref: each[0], flags })),
      conversations: refs.map((each) => ({ refs: each, unread: 2, flagged: false })),
    })
    expect(overlaid(page([[a, b], [c]]), queueEffect([action('trash', { refs: [a, b] })]))).toEqual(page([[c]]))
    // Its latest message alone moved: the conversation stays.
    expect(overlaid(page([[a, b]]), queueEffect([action('trash', { refs: [a] })]))).toEqual(page([[a, b]]))
    expect(overlaid(page([[a, b]]), queueEffect([action('flag', { refs: [a, b], seen: true })]))).toEqual({
      messages: [{ ref: a, flags: { ...flags, seen: true } }],
      conversations: [{ refs: [a, b], unread: 0, flagged: false }],
    })
  })

  it('marks a conversation read again unread, and starred, by what the queue sets on its messages', () => {
    const read = { seen: true, flagged: false, handled: false }
    const page = { messages: [{ ref: a, flags: read }], conversations: [{ refs: [a, b], unread: 0, flagged: false }] }
    expect(overlaid(page, queueEffect([action('flag', { refs: [a, b], seen: false })]))).toEqual({
      messages: [{ ref: a, flags: { ...read, seen: false } }],
      conversations: [{ refs: [a, b], unread: 2, flagged: false }],
    })
    // An older message of it starred: the conversation is.
    expect(overlaid(page, queueEffect([action('flag', { refs: [b], flagged: true })]))).toEqual({
      messages: [{ ref: a, flags: read }],
      conversations: [{ refs: [a, b], unread: 0, flagged: true }],
    })
  })
})
