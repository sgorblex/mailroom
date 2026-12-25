/**
 * The sync of *Offline mail* (`docs/requirements/offline.md`, *Sync*): the open app reads what is
 * to be kept, as it would read it to show it, and the service worker keeps each answer
 * (`sw/offline.ts`). Each kept list newest first down to 30 days back, then each message not kept
 * yet (its read, its whole text where that read leaves some out, its HTML document, its
 * conversation, its attachments up to 1 MB), one request at a time; then the worker drops every
 * message no longer in those 30 days.
 */
import type { Account } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import type { MessageItem, MessagePage, MessageView, ViewKey, ViewPage } from '@/api/mail.ts'

import type { OfflineConfig } from './config.ts'
import { leavesTextOut, MAX_PART_BYTES } from './policy.ts'

/** How far back the kept lists go. */
export const KEEP_MS = 30 * 24 * 60 * 60_000

/** The most pages of one list a sync reads: past it, a list is kept as far as it got. */
export const MAX_PAGES = 40

/** The most messages of one conversation read. */
const MAX_THREAD_READS = 10

/** A pause between two of a message's reads, so the server's own work is not crowded out. */
export const PAUSE_MS = 150

/** What the sync reads through: the app's API, so the worker keeps what the screens will ask. */
export interface SyncReads {
  /** What the mail screen reads around the lists: the user, views, quick views, tags and the
   * like, read before *Offline mail* was on perhaps. */
  around: (signal: AbortSignal) => Promise<void>
  accounts: (signal: AbortSignal) => Promise<Account[]>
  folders: (account: number, signal: AbortSignal) => Promise<unknown>
  folderPage: (account: number, folder: string, cursor: string | null, signal: AbortSignal) => Promise<MessagePage>
  viewPage: (view: ViewKey, cursor: string | null, signal: AbortSignal) => Promise<ViewPage>
  message: (ref: string, signal: AbortSignal) => Promise<MessageView>
  thread: (ref: string, signal: AbortSignal) => Promise<MessagePage>
  /** The refs of the conversation of `ref` as the worker kept it; null if it kept none. */
  keptThread: (ref: string) => Promise<string[] | null>
  /** The message's whole text, quotes included, for the search on the device. */
  text: (ref: string, signal: AbortSignal) => Promise<void>
  /** The HTML document, as the message view shows it in the device's theme. */
  document: (ref: string, signal: AbortSignal) => Promise<void>
  /** An attachment. */
  part: (ref: string, part: string, signal: AbortSignal) => Promise<void>
  /** The refs whose read the worker kept already. */
  keptRefs: () => Promise<ReadonlySet<string>>
  /** Those of them whose whole text the worker is to be asked for still (opened online, say). */
  refsWithoutText: () => Promise<ReadonlySet<string>>
  pause: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface SyncResult {
  /** Every message in the kept lists' 30 days: what the worker keeps. */
  refs: Set<string>
  /** Messages read now, not kept before. */
  read: number
  /** Messages the server refused to read (gone since the list, say): the next sync tries again. */
  refused: number
  /** Accounts (their display names) the server refused to list, a login it cannot make, say:
   * their mail kept before stays, as `refs` does not cover it. */
  skipped: string[]
  /** Whether a list was refused (an account above, or a kept folder gone): `refs` is then not
   * every message in the window, and nothing may be dropped for not being in it. */
  partial: boolean
}

/** A row's messages: a conversation's, else its own. */
function rowRefs(row: MessageItem): string[] {
  return row.conversation?.refs ?? [row.ref]
}

/** When a row is dated (ms), or null where it says no date or one that does not parse. */
function timeOf(row: MessageItem): number | null {
  const date = row.date === null ? Number.NaN : Date.parse(row.date)
  return Number.isNaN(date) ? null : date
}

function inWindow(row: MessageItem, since: number): boolean {
  const date = timeOf(row)
  return date === null || date >= since
}

/** Whether `error` is the server's refusal of one read, which leaves the rest to read; anything
 * else (an abort, the network gone) stops the sync. */
function refusedOnly(error: unknown, signal: AbortSignal): boolean {
  return !signal.aborted && error instanceof ApiRequestError
}

/** Reads a list's pages newest first until a row is older than `since`; the rows within. */
async function readList(
  page: (cursor: string | null) => Promise<{ messages: MessageItem[]; next_cursor: string | null }>,
  since: number,
): Promise<MessageItem[]> {
  const rows: MessageItem[] = []
  let cursor: string | null = null
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const read = await page(cursor)
    const within = read.messages.filter((row) => inWindow(row, since))
    rows.push(...within)
    if (read.next_cursor === null || within.length < read.messages.length) {
      break
    }
    cursor = read.next_cursor
  }
  return rows
}

/**
 * Reads the kept folders of every account and *All inboxes*, then every message not kept yet,
 * newest first. A list the server refuses is passed over, an account whose folders it refuses
 * too (named in `skipped`). Stops where `signal` aborts (offline again, signed out, turned off): what was read
 * stays kept, and the next sync takes up the rest.
 */
export async function syncKept(config: OfflineConfig, reads: SyncReads, signal: AbortSignal, now = Date.now()): Promise<SyncResult> {
  const since = now - KEEP_MS
  await reads.around(signal)
  const accounts = await reads.accounts(signal)
  const rows: MessageItem[] = []
  const skipped: string[] = []
  let partial = false
  /** The rows of a list, or none where the server refuses it: the rest is read all the same. */
  const listed = async (list: () => Promise<MessageItem[]>): Promise<MessageItem[]> => {
    try {
      return await list()
    } catch (error) {
      if (!refusedOnly(error, signal)) {
        throw error
      }
      partial = true
      return []
    }
  }
  for (const account of accounts) {
    try {
      // Read for the worker to keep, as the mail screen lists the account's folders.
      await reads.folders(account.id, signal)
    } catch (error) {
      if (!refusedOnly(error, signal)) {
        throw error
      }
      skipped.push(account.display_name)
      partial = true
      continue
    }
    for (const folder of ['INBOX', ...(config.folders[String(account.id)] ?? [])]) {
      rows.push(...(await listed(() => readList((cursor) => reads.folderPage(account.id, folder, cursor, signal), since))))
    }
  }
  rows.push(...(await listed(() => readList((cursor) => reads.viewPage('all_inboxes', cursor, signal), since))))

  const refs = new Set(rows.flatMap(rowRefs))
  const kept = await reads.keptRefs()
  const withoutText = await reads.refsWithoutText()
  const newestFirst = [...new Map(rows.map((row) => [row.ref, row])).values()].sort((a, b) => (timeOf(b) ?? 0) - (timeOf(a) ?? 0))
  let read = 0
  let refused = 0
  for (const row of newestFirst) {
    let messages = rowRefs(row)
    if (row.conversation !== undefined && row.conversation.count > 1) {
      try {
        messages = await conversationOf(row, kept, reads, signal, since)
      } catch (error) {
        if (!refusedOnly(error, signal)) {
          throw error
        }
        refused += 1
      }
      messages.forEach((ref) => refs.add(ref))
    }
    for (const ref of messages.slice(0, MAX_THREAD_READS)) {
      if (kept.has(ref) && !withoutText.has(ref)) {
        continue
      }
      try {
        if (kept.has(ref)) {
          await reads.text(ref, signal)
        } else {
          await readWhole(ref, reads, signal)
          read += 1
        }
      } catch (error) {
        if (!refusedOnly(error, signal)) {
          throw error
        }
        refused += 1
      }
      await reads.pause(PAUSE_MS, signal)
    }
  }
  return { refs, read, refused, skipped, partial }
}

/** The messages of a conversation's row as its view opens it, its own copies (Sent) too: read
 * again only when the row names one not kept, else as the worker kept it. */
async function conversationOf(row: MessageItem, kept: ReadonlySet<string>, reads: SyncReads, signal: AbortSignal, since: number): Promise<string[]> {
  if (rowRefs(row).every((ref) => kept.has(ref))) {
    const known = await reads.keptThread(row.ref)
    if (known !== null) {
      return known
    }
  }
  const thread = await reads.thread(row.ref, signal)
  return thread.messages.filter((message) => inWindow(message, since)).map((message) => message.ref)
}

/** A message's read, its whole text when that leaves some out, its HTML document when it has one,
 * and its attachments up to 1 MB. */
async function readWhole(ref: string, reads: SyncReads, signal: AbortSignal): Promise<void> {
  const view = await reads.message(ref, signal)
  if (leavesTextOut(view.text)) {
    await reads.text(ref, signal)
  }
  if (view.has_html) {
    await reads.document(ref, signal)
  }
  for (const part of view.attachments) {
    if (part.size <= MAX_PART_BYTES) {
      await reads.part(ref, part.part, signal)
    }
  }
}
