import { useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'

import { ApiRequestError } from '@/api/http.ts'
import { findDraft, saveDraft, type MailAddress, type ScheduledSend, type SendResult } from '@/api/mail.ts'
import { useConnection, useServerReached } from '@/lib/connection.ts'

import { draftUpload } from './draft-model.ts'
import { mailCodeMessage } from './messages.ts'
import { amendOutbox, markSending, readOutboxEntry, removeOutbox, useOutbox, type OutboxEntry } from './outbox.ts'
import { draftGone } from './save-queue.ts'
import { runSend, type SendEnd } from './send-flow.ts'

/** How long the Outbox waits after Mailroom was not reached before it tries again. */
export const RETRY_MS = 30_000

/** How a message of the Outbox went. */
export type OutboxEnd =
  /** Mailroom was not reached: it waits in the Outbox still. */
  | { kind: 'unreached' }
  /** The server would not keep it, with `code`: it waits for the user to change it. */
  | { kind: 'refused'; code: string }
  /** It left the Outbox, as a send that ended thus; one that did not go is in Drafts. */
  | Exclude<SendEnd, { kind: 'refused' }>

/** Answers that say nothing of the message: Mailroom not reached through the proxy, signed out,
 * or asked to wait. The message waits for the next try. */
const WAIT_STATUSES = new Set([401, 403, 408, 429, 502, 503, 504])

/** What an error says of the message: `wait` (not reached), the code the server refused it with,
 * or `server` (an error of the server's own). */
function errorOutcome(error: unknown): 'wait' | 'server' | { code: string } {
  if (!(error instanceof ApiRequestError) || WAIT_STATUSES.has(error.status)) {
    return 'wait'
  }
  return error.status < 500 ? { code: error.code ?? 'refused' } : 'server'
}

/** The entry saved as its draft: the draft's ref, or null when the server does not say it yet. */
async function savedRef(entry: OutboxEntry, ref: string | null): Promise<string | null> {
  const { fields, files } = draftUpload(entry.form, entry, ref)
  const saved = await saveDraft(fields, files)
  if (saved.ref !== null) {
    return saved.ref
  }
  return (await findDraft(entry.form.account, entry.composeId))?.ref ?? null
}

/** The entry saved as its draft, over the version the server holds now when `entry.ref` is
 * stale (saved again elsewhere). Gone from Drafts altogether, it was sent or deleted there:
 * `stale_reference`, never saved anew, so that it cannot go twice. */
async function savedOver(entry: OutboxEntry): Promise<string | null> {
  try {
    return await savedRef(entry, entry.ref)
  } catch (error) {
    if (!draftGone(error)) {
      throw error
    }
    const current = await findDraft(entry.form.account, entry.composeId)
    if (current === null) {
      throw error
    }
    return await savedRef(entry, current.ref)
  }
}

/**
 * Sends the message of the Outbox `entry`, as the composer sends: saved as its draft first (over
 * the version `entry.ref` names, if any), then sent, held for the user's Undo when `undoable`.
 * Once a draft holds it, its ref is kept in the entry, so that a try cut short replaces that
 * version rather than leaving two.
 */
export async function sendEntry(entry: OutboxEntry, undoable: boolean, signal: AbortSignal): Promise<OutboxEnd> {
  const cut = (): boolean => signal.aborted
  let ref: string | null
  try {
    ref = await savedOver(entry)
  } catch (error) {
    const outcome = draftGone(error) ? { code: 'stale_reference' } : errorOutcome(error)
    // Saving again cannot send twice: an error of the server's waits for the next try too.
    if (typeof outcome === 'string') {
      return { kind: 'unreached' }
    }
    await amendOutbox({ ...entry, refused: outcome.code })
    return { kind: 'refused', code: outcome.code }
  }
  if (ref === null || cut()) {
    return { kind: 'unreached' }
  }
  if (ref !== entry.ref) {
    await amendOutbox({ ...entry, ref })
  }
  const end = await runSend(ref, false, signal, undoable)
  // Cut short (the page going): the next try asks again, and the send's key keeps it from going twice.
  if (cut() && end.kind === 'unknown') {
    return { kind: 'unreached' }
  }
  if (end.kind === 'refused') {
    const outcome = end.gone ? { code: 'stale_reference' } : errorOutcome(end.error)
    if (outcome === 'wait') {
      return { kind: 'unreached' }
    }
    if (outcome === 'server') {
      // Asked after a lost answer: only the Sent folder can tell whether it went.
      await removeOutbox(entry.composeId)
      return { kind: 'unknown' }
    }
    await amendOutbox({ ...entry, ref, refused: outcome.code })
    return { kind: 'refused', code: outcome.code }
  }
  await removeOutbox(entry.composeId)
  return end
}

/** The entry's subject, or the words for none. */
export function subjectOf(t: TFunction, entry: OutboxEntry): string {
  return entry.form.subject === '' ? t('message.noSubject') : entry.form.subject
}

/** How a message of the Outbox went, when it did not go: a toast's words. */
export function outboxEndMessage(t: TFunction, end: Extract<OutboxEnd, { kind: 'refused' | 'failed' | 'unknown' }>, entry: OutboxEntry): string {
  const subject = subjectOf(t, entry)
  switch (end.kind) {
    case 'refused':
      return t('outbox.refused', { subject, reason: mailCodeMessage(t, end.code) })
    case 'failed':
      return t('outbox.failed', { subject, reason: end.code === null ? '' : mailCodeMessage(t, end.code) }).trim()
    case 'unknown':
      return t('outbox.unknown', { subject })
  }
}

/** One page at a time sends the Outbox, where the browser can say so. */
function oneAtATime(work: () => Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator) {
    return navigator.locks.request('mailroom-outbox', work)
  }
  return work()
}

export interface OutboxHooks {
  /** The message open in the composer, which is not sent from here. */
  editing: string | null
  undoable: boolean
  held: (send: ScheduledSend, composeId: string, to: MailAddress[]) => void
  sent: (result: SendResult) => void
  /** It did not go: refused, it waits in the Outbox; else it is in Drafts, or may have been delivered. */
  ended: (end: Extract<OutboxEnd, { kind: 'refused' | 'failed' | 'unknown' }>, entry: OutboxEntry) => void
}

/**
 * Sends the Outbox while the server answers this page, oldest first, one message at a time: each
 * time the Outbox changes or the server is reached again, and after `RETRY_MS` once it was not.
 */
export function useOutboxSender(hooks: OutboxHooks): void {
  const entries = useOutbox()
  const reached = useServerReached()
  const online = useConnection() === 'online'
  const latest = useRef(hooks)
  useEffect(() => {
    latest.current = hooks
  })
  // The signal of the round under way, if any; one asked for meanwhile follows it.
  const running = useRef<AbortSignal | null>(null)
  const missed = useRef(false)
  // A try that did not reach Mailroom: the next waits, unless the connection comes back meanwhile.
  const [resting, setResting] = useState(false)
  useEffect(() => {
    if (!resting) {
      return
    }
    const timer = setTimeout(() => {
      setResting(false)
    }, RETRY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [resting])
  // The connection back: the next try goes at once.
  const [wasOnline, setWasOnline] = useState(online)
  if (online !== wasOnline) {
    setWasOnline(online)
    if (online) {
      setResting(false)
    }
  }

  // Read again once a round sent something: what was put in the Outbox meanwhile is due too.
  const [round, setRound] = useState(0)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const own = new AbortController()
    controller.current = own
    return () => {
      own.abort()
    }
  }, [])

  useEffect(() => {
    const due = entries.filter((entry) => entry.refused === null && entry.composeId !== hooks.editing)
    const signal = controller.current?.signal
    if (signal === undefined || !reached || !online || resting || due.length === 0) {
      return
    }
    // A round of a controller since aborted (Strict Mode's second mount) does not hold this one up.
    if (running.current !== null && !running.current.aborted) {
      missed.current = true
      return
    }
    running.current = signal
    missed.current = false
    let progressed = false
    const stopped = (): boolean => signal.aborted
    void oneAtATime(async () => {
      for (const each of due) {
        // Another page may have sent it, or the user changed it, since it was read.
        const entry = await readOutboxEntry(each.composeId)
        if (stopped() || entry?.refused !== null || entry.composeId === latest.current.editing) {
          continue
        }
        const { undoable, held, sent, ended } = latest.current
        markSending(entry.composeId)
        let end: OutboxEnd
        try {
          end = await sendEntry(entry, undoable, signal)
        } catch {
          // The device's storage failed it: tried again later, as one not reached.
          end = { kind: 'unreached' }
        } finally {
          markSending(null)
        }
        if (stopped()) {
          return
        }
        progressed = true
        switch (end.kind) {
          case 'unreached':
            setResting(true)
            return
          case 'held':
            held(end.held, entry.composeId, [...entry.form.to, ...entry.form.cc, ...entry.form.bcc])
            break
          case 'sent':
            sent(end.result)
            break
          case 'already':
            break
          default:
            ended(end, entry)
        }
      }
    }).finally(() => {
      if (running.current === signal) {
        running.current = null
      }
      if ((progressed || missed.current) && !signal.aborted) {
        missed.current = false
        setRound((value) => value + 1)
      }
    })
  }, [entries, reached, online, resting, round, hooks.editing])
}
