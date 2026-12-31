import { vi, type Mock } from 'vitest'

import { DEFAULT_APPEARANCE } from '@/api/auth.ts'
import type { AccountId, AccountColour, Identity, Signature, SignatureChange, VacationChange, VacationReply } from '@/api/accounts.ts'
import type { Filter, RuleSet } from '@/api/filters.ts'
import type {
  AnsweringDraft,
  Draft,
  DraftFields,
  Finding,
  IndexFolder,
  MailFolder,
  MessageItem,
  ScheduledMark,
  MessagePage,
  MessagePart,
  MessageView,
  MutedThread,
  OrganizeGroup,
  SavedView,
  ScheduledSend,
  SendResult,
  ShownPart,
  Snooze,
  SourceFailure,
  SuggestedAddress,
  ViewPage,
} from '@/api/mail.ts'
import { isRoleView, ROLE_VIEWS } from '@/api/mail.ts'
import type { SavedText } from '@/api/saved-texts.ts'
import type { Tag } from '@/api/tags.ts'

type Defaulted = 'delimiter' | 'selectable' | 'uid_validity' | 'uid_next'
export type FakeFolder = Omit<MailFolder, Defaulted> & Partial<Pick<MailFolder, Defaulted>>

/** A fake folder as the API lists it: UIDVALIDITY 1 and UIDNEXT 1000 unless it says otherwise. */
export function listedFolder(folder: FakeFolder): MailFolder {
  return { delimiter: '/', selectable: true, uid_validity: 1, uid_next: 1000, ...folder }
}

const OFF_VACATION: VacationReply = { enabled: false, starts_on: null, ends_on: null, subject: '', html: '', text: '', identity: null, answering: false, indexed: true }

/** The accounts the tests use, and the names the fake lists them under. */
export const WORK = 1
export const HOME = 2
const ACCOUNT_NAMES: Record<AccountId, string> = { [WORK]: 'work', [HOME]: 'home' }

export interface FakeMailState {
  accounts: AccountId[]
  /** Each account's identities' signatures, by address, as `GET /accounts/{id}/signatures` lists them and the other methods change them; none unless it says so. */
  signatures?: Record<string, Record<string, Signature[]>>
  /** Each account's vacation reply as `GET /accounts/{id}/vacation` answers it and `PUT` keeps it; off unless it says so. */
  vacations?: Record<string, VacationReply>
  /** Whether a saved vacation reply is reached by new mail (`indexed`); true unless set. */
  vacationIndexed?: boolean
  /** Each account's folders; `delimiter` is `/` and `selectable` true unless they say otherwise (`listedFolder`). */
  folders: Record<string, FakeFolder[]>
  /** `"<account>/<folder path>"` → its messages, newest (highest uid) first. */
  messages: Record<string, MessageItem[]>
  /** Message views by ref; `include_quoted=true` answers `quoted` instead when it has one. */
  views: Record<string, MessageView & { quoted?: MessageView['text'] }>
  /** What a search answers, whatever the query. */
  searchResult?: MessagePage
  /** Requests (`"GET <path without query>"`, `"POST /api/v1/mail/search"`) answered with this status and body instead. */
  refuse?: Record<string, { status: number; body: unknown }>
  /** The messages whose images Mailroom no longer has, whatever their view's `remote_held` says. */
  heldGone?: string[]
  /** `"<account>/<folder path>"` → the code its group fails with in an organize batch. */
  groupFailures?: Record<string, string>
  /** Moves answer no `new_refs`, as from a server without COPYUID. */
  noNewRefs?: boolean
  /** Moves answer one `new_refs` fewer than they moved. */
  shortNewRefs?: boolean
  /** `"<account>/<folder path>"` → the code its group fails with after copying, the messages in both. */
  copiedNotRemoved?: Record<string, string>
  /** The user's open filter suggestions, as `GET /suggestions` lists them; `POST …/offered` marks one. */
  suggestions?: Record<string, unknown>[]
  /** Another tab claims every offer first: `POST …/offered` answers it was not this one's. */
  offeredElsewhere?: boolean
  /** Called with each request (`"POST /api/v1/mail/messages/flag"`, its body); the answer waits for the promise it returns. */
  hold?: (request: string, body: unknown) => Promise<void> | undefined
  /** What each account keeps Handled as; a keyword unless it says otherwise. */
  handled?: Record<string, string>
  /** Whether each account's server keeps keywords; `null` unless it says otherwise. */
  keywords?: Record<string, boolean | null>
  /** Each account's send mode; `drafts` unless it says otherwise. */
  sendModes?: Record<string, string>
  /** Each account's name and colour; `ACCOUNT_NAMES`' unless it says otherwise (else unnamed and shown by its login), without a colour. */
  names?: Partial<Record<AccountId, { name: string; colour: AccountColour | null }>>
  identities?: Record<string, Identity[]>
  attachmentMaxMb?: number
  /** The user's limit on To, Cc and Bcc together; 10 unless it says otherwise. */
  maxRecipients?: number
  /** The inline parts of a message a forward carries, by its ref. */
  inline?: Record<string, ShownPart[]>
  /** Drafts as `GET /drafts/{ref}` reads them, newest last. */
  drafts?: Draft[]
  /** What `POST /drafts/answering` finds those asked about in, by the Message-ID each answers; none unless it says otherwise. */
  answering?: AnsweringDraft[]
  /** What an import and `GET /drafts/{ref}/findings` answer; none unless it says otherwise. */
  findings?: Finding[]
  /** An import is refused with this code (`invalid_argument` as 400, `too_large` as 413). */
  importRefusal?: string
  /** The refs of the drafts sent as a test, in order. */
  tested?: string[]
  /** The answers to invitations posted, in order. */
  receiptsAnswered?: { ref: string; sent: boolean }[]
  invitesAnswered?: { ref: string; answer: string; answer_id: string }[]
  /** `false`: the server lacks UIDPLUS. */
  autosave?: boolean
  /**
   * The next save is answered with no ref, as when neither APPENDUID nor a search found it: the
   * version it was to replace stays, and the new one joins `unindexed`.
   */
  saveWithoutRef?: boolean
  /** Refs a search does not find yet, though the drafts are there. */
  unindexed?: string[]
  /** The next save cannot remove the version it replaces: both stay, and it answers `replaced: false`. */
  keepReplaced?: boolean
  /** What the next sends end as; a plain `sent` without it. */
  sendOutcome?: Pick<SendResult, 'state'> & Partial<SendResult>
  /** How many polls a send answers `sending` before it ends. */
  sendingPolls?: number
  /** How many polls a `sent` send answers unsettled, as a real one does until filing and what follows are done. */
  filingPolls?: number
  /** Held sends (an undoable Send, or one scheduled for later), by `scheduled_id`; `polls`: how many more reads answer `held` before the worker sends it. */
  scheduled?: Record<string, ScheduledSend & { polls: number }>
  /** How many reads a held send answers `held` before the worker sends it. */
  heldPolls?: number
  /** Claimed sends by key, as `core.sends` holds them. */
  sends?: Record<string, SendResult & { polls: number; filingPolls?: number }>
  /** What reached SMTP, once per delivery. */
  delivered?: { key: string; ref: string; text: string }[]
  /** The request is carried out, and its answer never comes back. */
  lose?: (request: string) => boolean
  /**
   * What `/messages/count` and `/messages/bulk` match, whatever the scope: `total` messages of
   * `folder` (INBOX unless it says otherwise) of WORK, of which each bulk call acts on up to 500.
   */
  /** `changing`: with a flag change as the action, how many it would change (else `total`). */
  matching?: { total: number; changing?: number; folder?: string; failures?: SourceFailure[] }
  /** Each account's Run filters; off unless it says otherwise. */
  runFilters?: Record<string, boolean>
  /** The rule sets and filters the filter routes keep, for what the mail screen offers to add. */
  ruleSets?: RuleSet[]
  filters?: Filter[]
  /** The muted threads the mute routes keep, one per muted message but for `conversations`. */
  muted?: MutedThread[]
  /** Refs of one conversation each, whose mutes answer the one muted thread. */
  conversations?: string[][]
  /** The muted thread each muted message's mute answered, by ref. */
  mutedBy?: Record<string, number>
  /** The snoozed messages the snooze routes keep; a snoozed message leaves its folder's list. */
  snoozes?: Snooze[]
  /** The user's tags the tag routes keep; none unless it says so. */
  tags?: Tag[]
  /** The user's saved texts the saved-text routes keep; none unless it says so. */
  savedTexts?: SavedText[]
  /** The quick views the quick-view routes keep; none unless it says so. */
  quickViews?: QuickViewRow[]
  /** `GET /mail/quick-views` fails while this is true. */
  quickViewsFail?: boolean
  /** What a list read with a quick view keeps (`quick_view`) where it has a filter: every row unless it says otherwise. */
  matchesQuick?: (row: MessageItem) => boolean
  /** What a quick view's count of messages left out answers; 0 unless it says otherwise. */
  leftOut?: number
  /** Lists answer newest first whatever the quick view asks, as a folder off the index does. */
  newestOnly?: boolean
  /** What `POST /mail/addresses` suggests from, in its order: those whose address or a word of the name starts with what was typed; none unless it says so. */
  addressBook?: SuggestedAddress[]
  /** Each account's folders as the index settings list them; an account without is 404 there. */
  index?: Record<string, { gmail?: boolean; folders: IndexFolder[] }>
  /** Ref → its conversation, for `group=thread` and `GET /messages/{ref}/thread`; a message without one is alone. */
  threads?: Record<string, string>
  /** The conversations (by their latest ref) whose latest sender is new to them (`latest_from_new_sender`); none unless it says otherwise. */
  newSenders?: string[]
  /** Conversation (by its `threads` key) → the mark of a reply to it held to send later; none unless it says otherwise. */
  scheduledThreads?: Record<string, ScheduledMark>
  /** Refuses the choice of All inboxes with subfolders. */
  failSave?: boolean
  /** `POST /mail/events/interest` answers 404 `stream_not_found`, as for a stream the server lost. */
  streamGone?: boolean
  /** The user's own age limit of the index, which `PUT /auth/me/index-max-age` sets; none unless it says otherwise. */
  indexMaxAgeDays?: number | null
  /** The instance's cap on it; none unless it says otherwise. */
  indexMaxAgeCap?: number | null
  /** Each account's folders whose new mail notifies, which `PUT /mail/notifications/accounts/{id}` sets; INBOX unless it says otherwise. */
  notifications?: Record<string, string[]>
  /** The user's saved views, which the view routes keep; none unless it says otherwise. */
  savedViews?: SavedView[]
  /** Each account's count of its folders' unread messages, each once (`GET .../folders/unread`); `null` unless it says otherwise. */
  foldersUnread?: Record<string, number>
  /**
   * A view's first page by key (`all_inboxes` or the id), else its folders' messages merged
   * (*All inboxes*: every account's INBOX; a search: `searchResult`), nothing left out.
   */
  viewPages?: Record<string, ViewPage>
  /** How many more times each refresh says it is still running; `null`: what it asks is off the index. */
  refreshing?: number | null
}

const REFRESH_ID = '7a0f8f1e-0000-4000-8000-000000000001'

/** The statuses of the mail codes the organize routes answer (`docs/requirements/mail-client.md`). */
const STATUS: Record<string, number> = {
  invalid_argument: 400,
  not_found: 404,
  mailbox_missing: 404,
  stale_reference: 409,
  auth_failed: 409,
  busy: 429,
  timeout: 504,
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

/** A coded mail refusal, as the API words one (`docs/requirements/mail-client.md`). */
export function refusal(status: number, code: string): { status: number; body: unknown } {
  return { status, body: { detail: { code, message: `Server text for ${code}` } } }
}

const notFound = (): Response => json(404, { detail: { code: 'not_found', message: 'No such message or part.' } })

/** A ref made up from the account, folder and uid, opaque to the client as the real one. */
function fakeRef(account: AccountId, folder: string, uid: number): string {
  return `ref-${String(account)}-${folder}-${String(uid)}`
}

/** The uid `fakeRef` put in the ref of `item`. */
function uidOf(item: MessageItem): number {
  return Number(/-(\d+)$/.exec(item.ref)?.[1] ?? Number.NaN)
}

/** A list item; `ref` is made up from the account, folder and uid (`fakeRef`). */
export function messageItem(account: AccountId, folder: string, uid: number, fields: Partial<MessageItem> = {}): MessageItem {
  return {
    ref: fakeRef(account, folder, uid),
    account_id: account,
    folder,
    date: '2026-10-30T09:12:00+00:00',
    from: { name: `Sender ${String(uid)}`, address: `sender${String(uid)}@example.org` },
    subject: `Message ${String(uid)}`,
    flags: { seen: true, flagged: false, answered: false, forwarded: false, draft: false, handled: false },
    has_attachments: false,
    preview: `Preview of ${String(uid)}`,
    size: 1000,
    tags: [],
    ...fields,
  }
}

/** `rows` (newest first) by conversation (`threads`): each one's latest, and the conversations, as `group=thread` answers. */
function byConversation(state: FakeMailState, rows: MessageItem[]): Pick<MessagePage, 'messages' | 'conversations'> {
  const groups = new Map<string, MessageItem[]>()
  for (const item of rows) {
    const key = state.threads?.[item.ref] ?? item.ref
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  const all = [...groups.values()]
  return {
    messages: all.flatMap((items) => items.slice(0, 1)),
    conversations: all.map((items) => ({
      count: items.length,
      unread: items.filter((item) => !item.flags.seen).length,
      participants: [...new Set(items.toReversed().map((item) => item.from.name || item.from.address))].slice(0, 4),
      has_attachments: items.some((item) => item.has_attachments),
      flagged: items.some((item) => item.flags.flagged),
      refs: items.map((item) => item.ref),
      listed_folders: Object.fromEntries(items.flatMap((item) => (item.listed_folder == null ? [] : [[item.ref, item.listed_folder]]))),
      latest_from_new_sender: items.length > 1 && (state.newSenders ?? []).includes(items[0]?.ref ?? ''),
      scheduled: state.scheduledThreads?.[state.threads?.[items[0]?.ref ?? ''] ?? ''] ?? null,
    })),
  }
}

/** A message view of `item`, plain text unless `fields` say otherwise; one with HTML opens in it, as the server's. */
export function messageView(item: MessageItem, fields: Partial<MessageView> = {}): MessageView {
  return {
    ref: item.ref,
    account_id: item.account_id,
    folder: item.folder,
    from: item.from,
    to: [{ name: '', address: 'me@example.org' }],
    cc: [],
    reply_to: [],
    date: item.date,
    subject: item.subject,
    message_id: '<id@example.org>',
    flags: item.flags,
    tags: item.tags,
    text: {
      content: `Body of ${item.subject}`,
      removed_chars: 0,
      incomplete: false,
      next_offset: null,
      quoted_omitted: false,
    },
    has_html: false,
    remote_images: 0,
    loadable_remote_images: 0,
    attachments: [],
    calendar: null,
    invite: null,
    receipt: null,
    receipts_back: null,
    headers: {
      mailing_list: null,
      authentication: [],
      dkim_signatures: [],
      from_fields: 1,
      delivered_to: [],
      truncated: false,
    },
    sender_mismatch: false,
    lookalike: null,
    sent_to: null,
    authentication: {
      verified: false,
      spf: null,
      spf_domain: null,
      dkim: null,
      dkim_domain: null,
      dmarc: null,
      dmarc_pass: false,
      from_domain: null,
    },
    remote_trusted: false,
    remote_held: false,
    one_click_unsubscribe: false,
    preferred_view: fields.has_html === true ? 'html' : 'text',
    ...fields,
  }
}

/**
 * The organize routes over `state`: a move takes the messages out of their folder's list into the
 * destination's (a new ref, as after COPYUID), a flag change writes the list item and the view.
 */
function organize(
  state: FakeMailState,
  route: string,
  body: {
    refs: string[]
    folder?: string
    account?: AccountId
    removal?: string
    seen?: boolean
    flagged?: boolean
    handled?: boolean
    add?: number[]
    remove?: number[]
  },
): Response {
  if (body.refs.length === 0 || body.refs.length > 50) {
    return json(422, { detail: [{ type: 'too_long', loc: ['body', 'refs'], msg: 'List should have at most 50 items' }] })
  }
  const located = body.refs.map((ref) => {
    for (const [key, items] of Object.entries(state.messages)) {
      const item = items.find((message) => message.ref === ref)
      if (item !== undefined) {
        return { key, item }
      }
    }
    return null
  })
  if (located.some((found) => found === null)) {
    return notFound()
  }
  const groups = new Map<string, MessageItem[]>()
  for (const found of located) {
    if (found !== null) {
      groups.set(found.key, [...(groups.get(found.key) ?? []), found.item])
    }
  }
  const results: OrganizeGroup[] = [...groups].map(([key, items]) => {
    const { account_id: account, folder } = items[0] ?? messageItem(0, '', 0)
    const group: OrganizeGroup = {
      account,
      folder,
      ok: true,
      count: items.length,
      new_refs: null,
      destination_account: null,
      junk: null,
      flags: [],
      error: null,
    }
    const failed = (code: string): OrganizeGroup => ({
      ...group,
      ok: false,
      count: 0,
      error: { code, message: `Server text for ${code}` },
    })
    const code = state.groupFailures?.[key]
    if (code !== undefined) {
      return failed(code)
    }
    if (route === 'tag') {
      const order = (state.tags ?? []).map((tag) => tag.id)
      const changed = new Map(
        items.map((item) => {
          const held = new Set(item.tags)
          body.add?.forEach((id) => held.add(id))
          body.remove?.forEach((id) => held.delete(id))
          return [item.ref, order.filter((id) => held.has(id))]
        }),
      )
      state.messages[key] = (state.messages[key] ?? []).map((item) => {
        const tags = changed.get(item.ref)
        return tags === undefined ? item : { ...item, tags }
      })
      for (const [ref, tags] of changed) {
        const view = state.views[ref]
        if (view !== undefined) {
          state.views[ref] = { ...view, tags }
        }
      }
      return {
        ...group,
        new_refs: [],
        flags: items.map((item) => ({ ref: item.ref, seen: item.flags.seen, flagged: item.flags.flagged, handled: item.flags.handled, tags: changed.get(item.ref) ?? [] })),
      }
    }
    if (route === 'flag') {
      const starred = state.handled?.[String(account)] === 'star'
      // Written anew, never in place: tests share their items.
      const changed = new Map(
        items.map((item) => [
          item.ref,
          {
            ...item.flags,
            seen: body.seen ?? item.flags.seen,
            flagged: body.flagged ?? (starred ? body.handled : undefined) ?? item.flags.flagged,
            handled: body.handled ?? (starred ? body.flagged : undefined) ?? item.flags.handled,
          },
        ]),
      )
      state.messages[key] = (state.messages[key] ?? []).map((item) => {
        const flags = changed.get(item.ref)
        return flags === undefined ? item : { ...item, flags }
      })
      for (const [ref, flags] of changed) {
        const view = state.views[ref]
        if (view !== undefined) {
          state.views[ref] = { ...view, flags }
        }
      }
      return {
        ...group,
        new_refs: [],
        flags: [...changed].map(([ref, flags]) => ({
          ref,
          seen: flags.seen,
          flagged: flags.flagged,
          handled: flags.handled,
        })),
      }
    }
    const role = route === 'archive' || route === 'junk' || route === 'trash' ? route : null
    const destination = role === null ? body.folder : state.folders[account]?.find((each) => each.role === role)?.path
    if (destination === undefined) {
      return failed('unsupported')
    }
    // A move to another account lands there; any other move stays in the account.
    const to = route === 'move-to-account' ? (body.account ?? account) : account
    // New uids above the destination's, as a server gives them, so its list stays in uid order.
    const there = state.messages[`${String(to)}/${destination}`] ?? []
    const top = Math.max(0, ...there.map(uidOf))
    const moved = items.map((item, index) => ({
      ...item,
      ref: fakeRef(to, destination, top + items.length - index),
      account_id: to,
      folder: destination,
    }))
    const newRefs = moved.map((item) => item.ref)
    const copiedOnly = state.copiedNotRemoved?.[key]
    state.messages[`${String(to)}/${destination}`] = [...moved, ...there]
    if (copiedOnly !== undefined) {
      // Copied there, but still here: the group fails with the copies' refs.
      return { ...failed(copiedOnly), destination_account: to, new_refs: newRefs }
    }
    state.messages[key] = (state.messages[key] ?? []).filter((item) => !items.includes(item))
    return {
      ...group,
      new_refs: state.noNewRefs === true ? null : state.shortNewRefs === true ? newRefs.slice(1) : newRefs,
      destination_account: route === 'move-to-account' ? to : null,
    }
  })
  const first = results.find((result) => result.error !== null)
  // A move to another account that made copies answers them, failed or not: they are in both.
  const copied = route === 'move-to-account' && results.some((result) => (result.new_refs?.length ?? 0) > 0)
  if (first?.error != null && results.every((result) => !result.ok) && !copied) {
    return json(STATUS[first.error.code] ?? 502, { detail: first.error })
  }
  return json(200, { results })
}

const refuse = (status: number, code: string): Response => {
  const { body } = refusal(status, code)
  return json(status, body)
}

/** A save refused for the send that holds its draft, which the refusal names. */
function heldRefusal(send: { send_id: string; state: string; code: string | null }): { status: number; body: unknown } {
  const { send_id, state, code } = send
  return {
    status: 409,
    body: {
      detail: { code: 'draft_not_editable', message: 'Server text for draft_not_editable', send: { send_id, state, code } },
    },
  }
}

let nextUid = 500

function defaultIdentity(state: FakeMailState, account: AccountId): string | null {
  const identities = state.identities?.[account] ?? []
  return (identities.find((each) => each.default === true) ?? identities[0])?.address ?? null
}

function isOff(state: FakeMailState, account: AccountId): boolean {
  return state.sendModes?.[account] === 'off'
}

function deliverable(address: string): boolean {
  return /^[!-~]+@[!-~]+$/.test(address)
}

/** The account's Drafts list holds the draft under its new ref, as the server's folder would. */
function listDraft(state: FakeMailState, draft: Draft, previous: string | null): void {
  const key = `${String(draft.account)}/Drafts`
  const list = state.messages[key]
  if (list === undefined) {
    return
  }
  const uid = Number(/-(\d+)$/.exec(draft.ref)?.[1] ?? 0)
  const item = messageItem(draft.account, 'Drafts', uid, { ref: draft.ref, subject: draft.subject })
  state.messages[key] = [item, ...list.filter((each) => each.ref !== previous)]
  state.views[draft.ref] = messageView(item, { flags: { ...item.flags, draft: true } })
}

function unlistDraft(state: FakeMailState, draft: Draft): void {
  const key = `${String(draft.account)}/Drafts`
  const list = state.messages[key]
  if (list !== undefined) {
    state.messages[key] = list.filter((each) => each.ref !== draft.ref)
  }
}

/** The attachment a `keep` entry names: a part of another draft or of a message view. */
function keptPart(state: FakeMailState, keep: { ref: string; part: string; inline?: boolean; name?: string }): MessagePart | undefined {
  const draft = state.drafts?.find((each) => each.ref === keep.ref)
  const parts = keep.inline === true ? (draft?.inline ?? state.inline?.[keep.ref]) : (draft?.parts ?? state.views[keep.ref]?.attachments)
  const found = parts?.find((part) => part.part === keep.part)
  return found === undefined ? undefined : { ...found, name: keep.name ?? found.name }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The text the server would send `html` with, near enough for a test. */
export function fakeHtmlText(html: string): string {
  return html
    .replace(/<\/(p|div|li|blockquote)>/g, '\n')
    .replace(/<br>/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

function holdsDraft(send: { state: string } | null | undefined): boolean {
  return send !== null && send !== undefined && send.state !== 'failed'
}

/** A save's fields, its `html` part among them. */
function draftFieldsOf(form: FormData): DraftFields {
  const html = form.get('html')
  return { ...(JSON.parse(form.get('draft') as string) as Omit<DraftFields, 'html'>), html: typeof html === 'string' ? html : null }
}

function saveDraftAnswer(state: FakeMailState, form: FormData): Response {
  const fields = draftFieldsOf(form)
  if (isOff(state, fields.account)) {
    return refuse(409, 'send_disabled')
  }
  const addresses = [...fields.to, ...fields.cc, ...fields.bcc]
  if (addresses.some((each) => !deliverable(each.address))) {
    return refuse(422, 'recipient_refused')
  }
  if (addresses.length > (state.maxRecipients ?? 10)) {
    return refuse(400, 'invalid_argument')
  }
  const drafts = state.drafts ?? []
  const old = fields.ref === null ? undefined : drafts.find((each) => each.ref === fields.ref)
  const own = fields.ref === null || (old !== undefined && old.compose_id !== null)
  const holding = own ? null : (state.sends?.[fields.ref ?? ''] ?? old?.send)
  if (holding !== null && holding !== undefined && holdsDraft(holding)) {
    const { status, body } = heldRefusal(holding)
    return json(status, body)
  }
  if (fields.ref !== null && old === undefined) {
    return refuse(404, 'not_found')
  }
  const keep = fields.keep.filter((each) => each.inline !== true)
  const keepInline = fields.keep.filter((each) => each.inline === true)
  const kept = keep.map((each) => keptPart(state, each))
  const keptInline = keepInline.map((each) => keptPart(state, each) as ShownPart | undefined)
  if (kept.includes(undefined) || keptInline.includes(undefined)) {
    return refuse(404, 'not_found')
  }
  const contentIds = fields.content_ids
  const allFiles = form.getAll('files[]') as File[]
  const uploaded = (file: File): MessagePart => ({ name: file.name, type: file.type, size: file.size, part: '' })
  const files = allFiles.slice(contentIds.length)
  const parts = [...kept.filter((part) => part !== undefined), ...files.map(uploaded)].map((part, index) => ({ ...part, part: String(index + 2) }))
  const { html } = fields
  const inline = [
    ...keptInline.filter((part) => part !== undefined),
    ...allFiles.slice(0, contentIds.length).map((file, index) => ({ ...uploaded(file), content_id: contentIds[index] ?? '' })),
  ]
    .filter((part) => html?.includes(`cid:${part.content_id}`) === true)
    .map((part, index) => ({ ...part, part: String(parts.length + index + 2) }))
  nextUid += 1
  const ref = fakeRef(fields.account, 'Drafts', nextUid)
  const draft: Draft = {
    ref,
    account: fields.account,
    compose_id: fields.compose_id,
    from: fields.from,
    to: fields.to,
    cc: fields.cc,
    bcc: fields.bcc,
    subject: fields.subject,
    text: html === null ? fields.text : fakeHtmlText(html),
    html,
    answers: fields.answers,
    forwards: fields.forwards,
    asks_receipt: fields.asks_receipt,
    lossy: false,
    designed: false,
    parts,
    inline,
    send: null,
    scheduled: null,
  }
  const autosave = state.autosave ?? true
  const hidden = state.saveWithoutRef === true
  const oldStays = hidden || state.keepReplaced === true
  state.saveWithoutRef = false
  state.keepReplaced = false
  state.drafts = [...drafts.filter((each) => oldStays || each !== old), draft]
  listDraft(state, draft, oldStays ? null : fields.ref)
  if (hidden) {
    state.unindexed = [...(state.unindexed ?? []), ref]
    return json(201, { ref: null, parts: [], inline: [], replaced: false, autosave })
  }
  return json(201, { ref, parts, inline, replaced: old !== undefined && !oldStays, autosave })
}

/** `POST /drafts?import=`: an .eml or an HTML file made a designed draft, or (`kept`) one saved again under new fields. */
function importAnswer(state: FakeMailState, mode: string, form: FormData): Response {
  const fields = JSON.parse(form.get('draft') as string) as Pick<DraftFields, 'account' | 'compose_id' | 'ref' | 'from'> & {
    subject: string | null
    to: Draft['to'] | null
    cc: Draft['cc'] | null
    bcc: Draft['bcc'] | null
  }
  if (state.importRefusal !== undefined) {
    const status = { too_large: 413, not_as_built: 409 }[state.importRefusal] ?? 400
    return refuse(status, state.importRefusal)
  }
  const drafts = state.drafts ?? []
  const old = fields.ref === null ? undefined : drafts.find((each) => each.ref === fields.ref)
  if (fields.ref !== null && old === undefined) {
    return refuse(404, 'not_found')
  }
  if (mode === 'kept' && old?.designed !== true) {
    return refuse(400, 'invalid_argument')
  }
  const files = mode === 'html' ? (form.getAll('files[]') as File[]) : []
  const parts =
    mode === 'kept'
      ? (old?.parts ?? [])
      : files.map((file, index) => ({ name: file.name, type: file.type, size: file.size, part: String(index + 2) }))
  nextUid += 1
  const draft: Draft = {
    ref: fakeRef(fields.account, 'Drafts', nextUid),
    account: fields.account,
    compose_id: fields.compose_id,
    from: fields.from,
    to: fields.to ?? [],
    cc: fields.cc ?? [],
    bcc: fields.bcc ?? [],
    subject: fields.subject ?? (mode === 'eml' ? 'Imported' : ''),
    text: 'Imported text',
    html: '<p>Imported</p>',
    answers: null,
    forwards: null,
    asks_receipt: false,
    lossy: false,
    designed: true,
    parts,
    inline: [],
    send: null,
    scheduled: null,
  }
  state.drafts = [...drafts.filter((each) => each !== old), draft]
  listDraft(state, draft, fields.ref)
  return json(201, { ref: draft.ref, parts, inline: [], replaced: old !== undefined, autosave: state.autosave ?? true, findings: state.findings ?? [] })
}

/** `POST /drafts/{ref}/test`: a send to the default identity, the draft left where it is. */
function testAnswer(state: FakeMailState, draft: Draft): Response {
  const to = defaultIdentity(state, draft.account) ?? `me@${String(draft.account)}.example`
  state.tested = [...(state.tested ?? []), draft.ref]
  return json(202, { send_id: startedSend(state, `test-${String(nextUid++)}`), to })
}

/** A send of no draft, under `key`, that ends as `sendOutcome` says: its id. */
function startedSend(state: FakeMailState, key: string): string {
  state.sends ??= {}
  const outcome = state.sendOutcome ?? { state: 'sent' }
  state.sends[key] = {
    send_id: `send-${key}`,
    code: null,
    filed: outcome.state === 'sent' ? true : null,
    rejected: [],
    notes: [],
    note_codes: [],
    settled: outcome.state === 'sent',
    ...outcome,
    polls: state.sendingPolls ?? 0,
  }
  return `send-${key}`
}

function prefillAnswer(state: FakeMailState, body: { ref: string; mode: string; quote?: string }): Response {
  const view = state.views[body.ref]
  if (view === undefined) {
    return notFound()
  }
  if (isOff(state, view.account_id)) {
    return refuse(409, 'send_disabled')
  }
  if (body.mode === 'unsubscribe') {
    const mailto = view.headers.mailing_list?.unsubscribe_mailto
    if (mailto === null || mailto === undefined) {
      return refuse(400, 'no_unsubscribe_address')
    }
    const url = new URL(mailto)
    return json(200, {
      account: view.account_id,
      from: view.sent_to ?? defaultIdentity(state, view.account_id),
      to: [{ name: '', address: url.pathname }],
      cc: [],
      bcc: [],
      subject: url.searchParams.get('subject') ?? 'unsubscribe',
      text: url.searchParams.get('body') ?? '',
      html: null,
      answers: null,
      forwards: null,
      attachments: [],
      inline: [],
    })
  }
  const forward = body.mode === 'forward'
  const shown = forward ? (state.inline?.[view.ref] ?? []) : []
  const sender = view.reply_to[0] ?? view.from
  const quoted = forward ? view.text.content : (body.quote ?? view.text.content)
  return json(200, {
    account: view.account_id,
    from: defaultIdentity(state, view.account_id),
    to: forward || sender === null ? [] : [sender],
    cc: body.mode === 'reply_all' ? view.to : [],
    bcc: [],
    subject: `${forward ? 'Fwd' : 'Re'}: ${view.subject}`,
    text: `\n\n> ${quoted}`,
    html: forward
      ? `<p></p><div>Forwarded message</div><p>${escapeHtml(view.text.content)}</p>${shown.map((part) => `<p><img src="cid:${part.content_id}"></p>`).join('')}`
      : `<p></p><div>${escapeHtml(view.from?.address ?? '')} wrote:</div><blockquote type="cite"><p>${escapeHtml(quoted)}</p></blockquote>`,
    answers: forward ? null : view.ref,
    forwards: forward ? view.ref : null,
    attachments: forward ? view.attachments.map((part) => ({ ...part, ref: view.ref })) : [],
    inline: shown.map((part) => ({ ...part, ref: view.ref })),
  })
}

function sendAnswer(state: FakeMailState, draft: Draft, confirmResend: boolean): Response {
  if (isOff(state, draft.account)) {
    return refuse(409, 'send_disabled')
  }
  if (draft.to.length + draft.cc.length + draft.bcc.length === 0) {
    return refuse(400, 'invalid_argument')
  }
  const key = draft.compose_id ?? draft.ref
  state.sends ??= {}
  const existing = state.sends[key]
  if (existing !== undefined) {
    if (existing.state === 'sent') {
      return json(200, existing)
    }
    if (existing.state === 'sending') {
      return json(202, { send_id: existing.send_id })
    }
    if (existing.state === 'unknown' && !confirmResend) {
      return refuse(409, 'delivery_unknown')
    }
  }
  const outcome = state.sendOutcome ?? { state: 'sent' }
  const send = {
    send_id: `send-${key}-${String(nextUid++)}`,
    code: null,
    filed: outcome.state === 'sent' ? true : null,
    rejected: [],
    notes: [],
    note_codes: [],
    settled: outcome.state === 'sent',
    ...outcome,
    polls: state.sendingPolls ?? 0,
    filingPolls: state.filingPolls ?? 0,
  }
  state.sends[key] = send
  if (send.state === 'sent') {
    state.delivered = [...(state.delivered ?? []), { key, ref: draft.ref, text: draft.text }]
    state.drafts = state.drafts?.filter((each) => each !== draft)
    unlistDraft(state, draft)
  }
  return json(202, { send_id: send.send_id })
}

function scheduledOf(held: ScheduledSend): ScheduledSend {
  const { scheduled_id, account, ref, subject, recipients, send_at, state, code, by, app } = held
  return { scheduled_id, account, ref, subject, recipients, send_at, remaining_ms: Math.max(0, Date.parse(send_at) - Date.now()), state, code, by, app }
}

function newHeld(state: FakeMailState, draft: Draft, sendAt: string): ScheduledSend & { polls: number } {
  return {
    scheduled_id: String(nextUid++),
    account: draft.account,
    ref: draft.ref,
    subject: draft.subject,
    recipients: [...draft.to, ...draft.cc, ...draft.bcc].map((each) => each.address),
    send_at: sendAt,
    remaining_ms: Math.max(0, Date.parse(sendAt) - Date.now()),
    state: 'held',
    code: null,
    by: 'user',
    app: null,
    polls: state.heldPolls ?? 0,
  }
}

/** An undoable Send: the draft held, as a held send. */
function holdAnswer(state: FakeMailState, draft: Draft): Response {
  if (isOff(state, draft.account)) {
    return refuse(409, 'send_disabled')
  }
  state.scheduled ??= {}
  const existing = Object.values(state.scheduled).find((each) => each.ref === draft.ref)
  // Held for later than an Undo: that is a send-later the user must cancel first.
  if (existing !== undefined && Date.parse(existing.send_at) > Date.now() + 10_000) {
    return refuse(409, 'already_scheduled')
  }
  const held = existing ?? newHeld(state, draft, new Date(Date.now() + 10_000).toISOString())
  state.scheduled[held.scheduled_id] = held
  return json(202, scheduledOf(held))
}

/** Send later: the draft held until `send_at`, which must still be to come. */
function scheduleAnswer(state: FakeMailState, draft: Draft, body: string): Response {
  if (isOff(state, draft.account)) {
    return refuse(409, 'send_disabled')
  }
  const sendAt = (JSON.parse(body) as { send_at: string }).send_at
  if (new Date(sendAt).getTime() <= Date.now()) {
    return refuse(400, 'invalid_argument')
  }
  state.scheduled ??= {}
  if (Object.values(state.scheduled).some((each) => each.ref === draft.ref)) {
    return refuse(409, 'already_scheduled')
  }
  const held = newHeld(state, draft, sendAt)
  state.scheduled[held.scheduled_id] = held
  return json(201, scheduledOf(held))
}

/** A held send read: `held` for its polls, then the worker sends it and its row goes. */
function scheduledAnswer(state: FakeMailState, id: string, method: string): Response {
  const held = state.scheduled?.[id]
  if (held === undefined) {
    return notFound()
  }
  const answer = scheduledOf(held)
  if (method === 'DELETE' && held.state === 'sending') {
    return refuse(409, 'send_started')
  }
  if (method === 'DELETE' || held.polls > 0) {
    if (method === 'DELETE') {
      delete state.scheduled?.[id]
    } else {
      held.polls -= 1
    }
    return json(200, answer)
  }
  delete state.scheduled?.[id]
  const draft = state.drafts?.find((each) => each.ref === held.ref)
  if (draft !== undefined) {
    sendAnswer(state, draft, false)
  }
  return notFound()
}

/** A held send moved to another time; a failed or started one is refused, as the API refuses it. */
function rescheduledAnswer(state: FakeMailState, id: string, body: { send_at: string }): Response {
  const held = state.scheduled?.[id]
  if (held === undefined) {
    return notFound()
  }
  if (held.state !== 'held') {
    return refuse(409, held.state === 'failed' ? 'send_failed' : 'send_started')
  }
  held.send_at = new Date(body.send_at).toISOString()
  return json(200, scheduledOf(held))
}

/** A retry for a draft that is gone reaches only a send keyed by its ref: one written elsewhere. */
function goneSendAnswer(state: FakeMailState, ref: string, confirmResend: boolean): Response {
  const existing = state.sends?.[ref]
  if (existing?.state === 'sent') {
    return json(200, existing)
  }
  if (existing?.state === 'sending') {
    return json(202, { send_id: existing.send_id })
  }
  return existing?.state === 'unknown' && !confirmResend ? refuse(409, 'delivery_unknown') : notFound()
}

function sendResult(state: FakeMailState, id: string): Response {
  const send = Object.values(state.sends ?? {}).find((each) => each.send_id === id)
  if (send === undefined) {
    return notFound()
  }
  if (send.polls > 0) {
    send.polls -= 1
    return json(200, { ...send, state: 'sending', filed: null, notes: [], note_codes: [], settled: false })
  }
  if (send.state === 'sent' && (send.filingPolls ?? 0) > 0) {
    send.filingPolls = (send.filingPolls ?? 0) - 1
    return json(200, { ...send, filed: null, notes: [], note_codes: [], settled: false })
  }
  return json(200, send)
}

/** The slice C routes over `state`, or `null` for another route. */
function composeRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const path = url.pathname
  const method = init?.method ?? 'GET'
  const text = typeof init?.body === 'string' ? init.body : '{}'
  if (path === '/api/v1/mail/drafts/prefill' && method === 'POST') {
    return prefillAnswer(state, JSON.parse(text) as { ref: string; mode: string; quote?: string })
  }
  if (path === '/api/v1/mail/drafts/answering' && method === 'POST') {
    const { message_ids: ids } = JSON.parse(text) as { message_ids: string[] }
    return json(200, { drafts: (state.answering ?? []).filter((draft) => ids.includes(draft.answers)) })
  }
  if (path === '/api/v1/mail/drafts' && method === 'POST') {
    const form = init?.body as FormData
    if (url.searchParams.get('convert') === 'text') {
      return json(200, { text: fakeHtmlText(form.get('html') as string) })
    }
    const mode = url.searchParams.get('import')
    if (mode !== null) {
      return importAnswer(state, mode, form)
    }
    const designed = state.drafts?.find((each) => each.ref === draftFieldsOf(form).ref)
    if (designed?.designed === true) {
      return refuse(400, 'invalid_argument')
    }
    return saveDraftAnswer(state, form)
  }
  if (path === '/api/v1/mail/drafts/find') {
    const composeId = url.searchParams.get('compose_id')
    const draft = (state.drafts ?? []).findLast(
      (each) =>
        each.compose_id === composeId &&
        String(each.account) === url.searchParams.get('account') &&
        state.unindexed?.includes(each.ref) !== true,
    )
    return draft === undefined ? notFound() : json(200, { ref: draft.ref, parts: draft.parts, inline: draft.inline })
  }
  if (path === '/api/v1/mail/sends') {
    const send = state.sends?.[url.searchParams.get('compose_id') ?? '']
    return send === undefined ? notFound() : sendResult(state, send.send_id)
  }
  let match = /^\/api\/v1\/mail\/sends\/([^/]+)$/.exec(path)
  if (match !== null) {
    return sendResult(state, decodeURIComponent(match[1] ?? ''))
  }
  if (path === '/api/v1/mail/scheduled') {
    const listed = Object.values(state.scheduled ?? {}).sort((a, b) => a.send_at.localeCompare(b.send_at))
    return json(200, { scheduled: listed.map(scheduledOf) })
  }
  match = /^\/api\/v1\/mail\/scheduled\/([^/]+)$/.exec(path)
  if (match !== null && method === 'PATCH') {
    return rescheduledAnswer(state, decodeURIComponent(match[1] ?? ''), JSON.parse(text) as { send_at: string })
  }
  if (match !== null) {
    return scheduledAnswer(state, decodeURIComponent(match[1] ?? ''), method)
  }
  match = /^\/api\/v1\/mail\/drafts\/([^/]+?)\/(findings|test)$/.exec(path)
  if (match !== null) {
    const designed = state.drafts?.find((each) => each.ref === decodeURIComponent(match?.[1] ?? ''))
    if (designed === undefined) {
      return notFound()
    }
    return match[2] === 'test' && method === 'POST' ? testAnswer(state, designed) : json(200, { findings: state.findings ?? [] })
  }
  match = /^\/api\/v1\/mail\/drafts\/([^/]+?)\/schedule$/.exec(path)
  if (match !== null && method === 'POST') {
    const held = state.drafts?.find((each) => each.ref === decodeURIComponent(match?.[1] ?? ''))
    return held === undefined ? notFound() : scheduleAnswer(state, held, text)
  }
  match = /^\/api\/v1\/mail\/drafts\/([^/]+?)(\/send)?$/.exec(path)
  if (match === null) {
    return null
  }
  const ref = decodeURIComponent(match[1] ?? '')
  const draft = state.drafts?.find((each) => each.ref === ref)
  const sending = match[2] !== undefined && method === 'POST'
  const sendBody = sending ? (JSON.parse(text) as { confirm_resend?: boolean; undoable?: boolean }) : {}
  const confirmResend = sendBody.confirm_resend === true
  if (draft === undefined) {
    return sending ? goneSendAnswer(state, ref, confirmResend) : notFound()
  }
  if (sending) {
    return sendBody.undoable === true && !confirmResend ? holdAnswer(state, draft) : sendAnswer(state, draft, confirmResend)
  }
  if (method === 'DELETE') {
    if (isOff(state, draft.account)) {
      return refuse(409, 'send_disabled')
    }
    state.drafts = state.drafts?.filter((each) => each !== draft)
    unlistDraft(state, draft)
    return json(200, { removed: 'expunged' })
  }
  const scheduled = Object.values(state.scheduled ?? {}).find((each) => each.ref === draft.ref && each.state !== 'failed')
  return json(200, { ...draft, scheduled: scheduled === undefined ? null : scheduledOf(scheduled) })
}

/** The folder writes over `state.folders` (`/` the delimiter), or `null` for another route. */
function folderRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const counted = /^\/api\/v1\/mail\/accounts\/([^/]+)\/folders\/unread$/.exec(url.pathname)
  if (counted !== null && (init?.method ?? 'GET') === 'GET') {
    const account = Number(counted[1])
    return json(200, { account_id: account, unread: state.foldersUnread?.[account] ?? null })
  }
  const match = /^\/api\/v1\/mail\/accounts\/([^/]+)\/folders(?:\/(rename|delete|mark-read))?$/.exec(url.pathname)
  if (match === null || init?.method !== 'POST') {
    return null
  }
  const account = Number(match[1])
  const folders = state.folders[account] ?? []
  const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
    parent?: string | null
    name?: string
    folder?: string
    messages?: number
    uid_validity?: number | null
    uid_next?: number | null
  }
  const target = (): string => (body.parent == null ? String(body.name) : `${body.parent}/${String(body.name)}`)
  if (match[2] === undefined) {
    const path = target()
    if (folders.some((each) => each.path === path)) {
      return refuse(409, 'folder_exists')
    }
    state.folders[account] = [...folders, { path, role: null, unread: 0, total: 0 }]
    return json(201, { account_id: account, path })
  }
  const from = String(body.folder)
  const folder = folders.find((each) => each.path === from)
  if (folder === undefined) {
    return refuse(404, 'mailbox_missing')
  }
  if (match[2] === 'mark-read') {
    if (body.uid_validity !== listedFolder(folder).uid_validity) {
      return refuse(409, 'stale_reference')
    }
    let marked = 0
    for (const item of state.messages[`${String(account)}/${from}`] ?? []) {
      // Without UIDs (a Gmail label's folder counted from the index), the server's own STATUS bounds it.
      if (!item.flags.seen && (body.uid_next == null || uidOf(item) < body.uid_next)) {
        item.flags = { ...item.flags, seen: true }
        marked += 1
      }
    }
    folder.unread = Math.max(0, folder.unread - marked)
    return json(200, { account_id: account, folder: from, marked })
  }
  if (match[2] === 'rename') {
    const to = target()
    const moved = (path: string): string => (path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
    state.folders[account] = folders.map((each) => ({ ...each, path: moved(each.path) }))
    state.messages = Object.fromEntries(
      Object.entries(state.messages).map(([key, items]) => [key.startsWith(`${String(account)}/`) ? `${String(account)}/${moved(key.slice(String(account).length + 1))}` : key, items]),
    )
    return json(200, { account_id: account, folder: from, path: to, rule_sets: [], filters: [], rule_sets_updated: true, all_accounts_rule_sets: [] })
  }
  if (body.messages !== folder.total) {
    return json(409, {
      detail: { code: 'folder_changed', message: 'The folder changed since it was read.', messages: folder.total },
    })
  }
  state.folders[account] = folders.filter((each) => each !== folder)
  return json(200, { account_id: account, folder: from, messages: folder.total })
}

/** A folder off the index, as the index settings list it. */
export function indexFolder(path: string, fields: Partial<IndexFolder> = {}): IndexFolder {
  return {
    path,
    delimiter: '/',
    role: null,
    indexed_as: 'folder',
    enabled: false,
    total: 0,
    state: null,
    error: null,
    indexed: null,
    unread: null,
    oldest_indexed: null,
    last_synced_at: null,
    ...fields,
  }
}

/** The index settings' routes and the user's age limit over `state.index`; `null` for another path. */
function indexRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  if (url.pathname === '/api/v1/auth/me/index-max-age' && init?.method === 'PUT') {
    const { index_max_age_days } = JSON.parse(init.body as string) as { index_max_age_days: number | null }
    state.indexMaxAgeDays = index_max_age_days
    return json(200, { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days, conversations: true, undo_send_seconds: 10 })
  }
  const match = /^\/api\/v1\/mail\/index\/accounts\/(\d+)(\/folders)?$/.exec(url.pathname)
  if (match === null) {
    return null
  }
  const index = state.index?.[match[1] ?? '']
  if (index === undefined) {
    return notFound()
  }
  if (match[2] === undefined) {
    const limits = [state.indexMaxAgeDays ?? null, state.indexMaxAgeCap ?? null].filter((days) => days !== null)
    return json(200, {
      account_id: Number(match[1]),
      gmail: index.gmail ?? false,
      max_age_days: limits.length === 0 ? null : Math.min(...limits),
      max_age_cap_days: state.indexMaxAgeCap ?? null,
      folders: index.folders,
    })
  }
  const { folder, enabled } = JSON.parse(init?.body as string) as { folder: string; enabled: boolean }
  const switched = (each: IndexFolder): IndexFolder =>
    enabled
      ? { ...each, enabled, state: 'pending', indexed: 0, unread: 0 }
      : indexFolder(each.path, { delimiter: each.delimiter, role: each.role, indexed_as: each.indexed_as, total: each.total })
  index.folders = index.folders.map((each) => (each.path === folder ? switched(each) : each))
  return json(200, { account_id: Number(match[1]), folder, enabled })
}

/** The desktop notifications' folder choice over `state.notifications`; `null` for another path. */
function notificationRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const chosen = (account: AccountId): { account_id: AccountId; folders: string[] } => ({
    account_id: account,
    folders: state.notifications?.[account] ?? ['INBOX'],
  })
  if (url.pathname === '/api/v1/mail/notifications') {
    return json(200, { accounts: state.accounts.map(chosen) })
  }
  const match = /^\/api\/v1\/mail\/notifications\/accounts\/(\d+)$/.exec(url.pathname)
  if (match === null || init?.method !== 'PUT') {
    return null
  }
  const account = Number(match[1])
  if (!state.accounts.includes(account)) {
    return notFound()
  }
  const { folders } = JSON.parse(init.body as string) as { folders: string[] }
  state.notifications = { ...state.notifications, [account]: folders }
  return json(200, chosen(account))
}

/** Counting and acting on `state.matching`, as the bulk routes do: refused unless `expected` is the count. */
function matchingRoutes(state: FakeMailState, bulk: boolean, body: { expected?: number; action?: { kind: string } }): Response {
  const found = state.matching ?? { total: 0 }
  const failures = found.failures ?? []
  // A flag change counts, and acts on, those it would change.
  const flag = body.action?.kind === 'flag' && found.changing !== undefined
  const matching = { ...found, total: flag ? (found.changing ?? 0) : found.total }
  const left = (count: number): void => {
    if (flag) {
      found.changing = count
    } else {
      found.total = count
    }
  }
  if (!bulk) {
    return json(200, { total: matching.total, failures })
  }
  if (matching.total > 5000 || body.expected !== matching.total) {
    const code = matching.total > 5000 ? 'too_many' : 'count_changed'
    return json(409, { detail: { code, message: `Server text for ${code}`, matching: matching.total } })
  }
  const group: OrganizeGroup = {
    account: WORK,
    folder: matching.folder ?? 'INBOX',
    ok: true,
    count: Math.min(500, matching.total),
    new_refs: [],
    destination_account: null,
    junk: null,
    flags: [],
    error: null,
  }
  const failed = state.groupFailures?.[`${String(WORK)}/${group.folder}`]
  if (failed !== undefined) {
    const error = { code: failed, message: `Server text for ${failed}` }
    return json(200, { done: 0, remaining: matching.total, results: [{ ...group, ok: false, count: 0, error }], failures })
  }
  left(matching.total - group.count)
  return json(200, { done: group.count, remaining: matching.total - group.count, results: [group], failures })
}

/** The rule set, filter and Run filters routes, as far as the mail screen calls them; `null` for another path. */
function filterRoutes(state: FakeMailState, path: string, init?: RequestInit): Response | null {
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  const ruleSets = (state.ruleSets ??= [])
  let match = /^\/api\/v1\/accounts\/(\d+)\/(rule-sets|filter-settings)$/.exec(path)
  if (match !== null) {
    const account = Number(match[1])
    if (match[2] === 'filter-settings') {
      state.runFilters = { ...state.runFilters, [account]: body['run_filters'] === true }
      return json(200, { run_filters: body['run_filters'] === true })
    }
    if (init?.method === 'POST') {
      const made = { ...(body as Omit<RuleSet, 'id' | 'account_id'>), id: 1000 + ruleSets.length, account_id: account }
      ruleSets.push(made)
      return json(201, made)
    }
    return json(
      200,
      ruleSets
        .filter((ruleSet) => ruleSet.account_id === account)
        .map((ruleSet) => ({
          ...ruleSet,
          filters: (state.filters ?? [])
            .filter((filter) => filter.rule_set_id === ruleSet.id)
            .map(({ name, enabled, spec }) => ({ name, enabled, spec })),
        })),
    )
  }
  const filterMatch = /^\/api\/v1\/filters\/(\d+)$/.exec(path)
  if (filterMatch !== null) {
    const filters = (state.filters ??= [])
    const index = filters.findIndex((filter) => filter.id === Number(filterMatch[1]))
    const found = filters[index]
    if (found === undefined) {
      return json(404, { detail: 'Not Found' })
    }
    if (init?.method === 'DELETE') {
      filters.splice(index, 1)
      return new Response(null, { status: 204 })
    }
    Object.assign(found, body)
    return json(200, found)
  }
  match = /^\/api\/v1\/rule-sets\/(\d+)(\/filters|\/order)?$/.exec(path)
  const ruleSet = ruleSets.find((each) => each.id === Number(match?.[1]))
  if (match === null || ruleSet === undefined) {
    return null
  }
  if (match[2] === '/order') {
    // The rule set's filters in the order given, each at its new position; the others stay.
    const ids = (body as { filter_ids: number[] }).filter_ids
    const all = state.filters ?? []
    const others = all.filter((filter) => filter.rule_set_id !== ruleSet.id)
    const ordered = ids.flatMap((id, position) => {
      const filter = all.find((each) => each.id === id)
      return filter === undefined ? [] : [{ ...filter, position }]
    })
    state.filters = [...others, ...ordered]
    return json(200, ordered)
  }
  if (match[2] !== undefined) {
    const filters = (state.filters ??= [])
    const filter: Filter = {
      ...(body as Pick<Filter, 'name' | 'enabled' | 'spec'>),
      id: Math.max(0, ...filters.map((each) => each.id)) + 1,
      rule_set_id: ruleSet.id,
      position: 0,
      updated_at: '2026-11-19T10:00:00+00:00',
      matches_30d: 0,
    }
    filters.push(filter)
    return json(201, filter)
  }
  if ((init?.method ?? 'GET') === 'GET') {
    const filters = (state.filters ?? []).filter((filter) => filter.rule_set_id === ruleSet.id)
    return json(200, { ...ruleSet, filters, automatic_misses_marks: false })
  }
  Object.assign(ruleSet, body)
  return json(200, ruleSet)
}

/** A list as the quick-view routes name it. */
interface PlaceRow {
  account_id: AccountId | null
  folder: string | null
  view: number | string | null
}

/** A quick view as the API answers it. */
export interface QuickViewRow {
  id: number
  name: string
  query: string | null
  order: 'newest' | 'oldest'
  hidden: string[]
  places: PlaceRow[] | null
  default_in: PlaceRow[]
}

export function folderPlace(account: AccountId, folder: string): PlaceRow {
  return { account_id: account, folder, view: null }
}

export function viewPlace(view: number | string): PlaceRow {
  return { account_id: null, folder: null, view }
}

export function quickViewRow(id: number, name: string, fields: Partial<QuickViewRow> = {}): QuickViewRow {
  return { id, name, query: null, order: 'newest', hidden: [], places: null, default_in: [], ...fields }
}

const isPlace =
  (a: PlaceRow) =>
  (b: PlaceRow): boolean =>
    a.account_id === b.account_id && a.folder === b.folder && a.view === b.view

/** The tag routes over `state.tags`: listing, making, changing, ordering and deleting them. */
function tagRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const match = /^\/api\/v1\/mail\/tags(?:\/(\d+|order))?$/.exec(url.pathname)
  if (match === null) {
    return null
  }
  const method = init?.method ?? 'GET'
  const tags = (state.tags ??= [])
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  const listed = (): Tag[] => tags.map((tag, position) => ({ ...tag, position }))
  if (match[1] === undefined && method === 'GET') {
    return json(200, listed())
  }
  if (match[1] === undefined && method === 'POST') {
    const name = String(body['name'])
    if (tags.some((tag) => tag.name.toLowerCase() === name.toLowerCase())) {
      return refuse(409, 'tag_exists')
    }
    const id = Math.max(0, ...tags.map((tag) => tag.id)) + 1
    const tag: Tag = { id, name, colour: body['colour'] as Tag['colour'], keyword: name.toLowerCase().replace(/ +/g, '_'), position: tags.length }
    tags.push(tag)
    return json(201, tag)
  }
  if (match[1] === 'order' && method === 'PUT') {
    const ids = body['ids'] as number[]
    state.tags = ids.flatMap((id) => tags.filter((tag) => tag.id === id))
    return json(200, state.tags.map((tag, position) => ({ ...tag, position })))
  }
  const at = tags.findIndex((tag) => tag.id === Number(match[1]))
  const found = tags[at]
  if (found === undefined) {
    return refuse(404, 'tag_not_found')
  }
  if (method === 'PATCH') {
    const changed = { ...found, ...(body as Partial<Tag>) }
    tags[at] = changed
    return json(200, changed)
  }
  if (method === 'DELETE') {
    tags.splice(at, 1)
    return new Response(null, { status: 204 })
  }
  return null
}

/** The saved-text routes over `state.savedTexts`: listing, adding, changing and removing them. */
function savedTextRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const match = /^\/api\/v1\/mail\/saved-texts(?:\/(\d+))?$/.exec(url.pathname)
  if (match === null) {
    return null
  }
  const method = init?.method ?? 'GET'
  const kept = (state.savedTexts ??= [])
  if (method === 'GET') {
    return json(200, kept)
  }
  const id = match[1] === undefined ? Math.max(0, ...kept.map((each) => each.id)) + 1 : Number(match[1])
  const others = kept.filter((each) => each.id !== id)
  if (method === 'DELETE') {
    state.savedTexts = others
    return new Response(null, { status: 204 })
  }
  const { name, html } = JSON.parse(init?.body as string) as Pick<SavedText, 'name' | 'html'>
  if (others.some((each) => each.name.toLowerCase() === name.toLowerCase())) {
    return refuse(409, 'saved_text_name_taken')
  }
  const saved = { id, name, html, text: html.replace(/<[^>]+>/g, '') }
  state.savedTexts = [...others, saved].sort((a, b) => a.name.localeCompare(b.name))
  return json(method === 'POST' ? 201 : 200, saved)
}

/** The quick-view routes over `state.quickViews`: listing, making, changing, ordering and deleting them, a list's default, and the count left out. */
function quickViewRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  if (/^\/api\/v1\/mail\/(accounts|views)\/[^/]+\/quick-views\/\d+\/left-out$/.test(url.pathname)) {
    return json(200, { left_out: state.leftOut ?? 0 })
  }
  const match = /^\/api\/v1\/mail\/quick-views(?:\/(\d+|order|default))?$/.exec(url.pathname)
  if (match === null) {
    return null
  }
  const method = init?.method ?? 'GET'
  const rows = (state.quickViews ??= [])
  const placed = ({ account_id = null, folder = null, view = null }: Partial<PlaceRow>): PlaceRow => ({ account_id, folder, view })
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  const setDefault = (place: PlaceRow, id: number | null): void => {
    for (const row of rows) {
      row.default_in = [...row.default_in.filter((each) => !isPlace(place)(each)), ...(row.id === id ? [place] : [])]
      if (row.id === id && row.places !== null && !row.places.some(isPlace(place))) {
        row.places.push(place)
      }
    }
  }
  const apply = (row: QuickViewRow): QuickViewRow => {
    const { default_here: here, places, ...fields } = body as {
      default_here?: { place: Partial<PlaceRow>; on: boolean }
      places?: Partial<PlaceRow>[] | null
    }
    Object.assign(row, fields)
    if (places !== undefined) {
      row.places = places?.map(placed) ?? null
    }
    if (here !== undefined) {
      setDefault(placed(here.place), here.on ? row.id : null)
    }
    return row
  }
  if (match[1] === undefined && method === 'GET') {
    return state.quickViewsFail === true ? json(500, { detail: 'Internal Server Error' }) : json(200, { quick_views: rows })
  }
  if (match[1] === 'order') {
    state.quickViews = (body['quick_view_ids'] as number[]).flatMap((id) => rows.filter((row) => row.id === id))
    return json(200, { quick_views: state.quickViews })
  }
  if (match[1] === 'default') {
    setDefault(placed(body['place'] as Partial<PlaceRow>), body['quick_view_id'] as number | null)
    return json(200, { quick_views: rows })
  }
  const id = match[1] === undefined ? null : Number(match[1])
  if (rows.some((row) => row.id !== id && row.name === body['name'])) {
    return refuse(409, 'quick_view_name_taken')
  }
  if (id === null) {
    const row = quickViewRow(Math.max(0, ...rows.map((each) => each.id)) + 1, '')
    rows.push(row)
    return json(201, apply(row))
  }
  const row = rows.find((each) => each.id === id)
  if (row === undefined) {
    return json(404, { detail: { code: 'quick_view_not_found', message: 'No such quick view.' } })
  }
  if (method === 'DELETE') {
    state.quickViews = rows.filter((each) => each !== row)
    return new Response(null, { status: 204 })
  }
  return json(200, apply(row))
}

/** `rows` (newest first) read with the quick view of `id` (`null`: none): what its filter keeps, in its order. */
function quickly(state: FakeMailState, id: string | number | null | undefined, rows: readonly MessageItem[]): { messages: MessageItem[]; order: 'newest' | 'oldest' } {
  const quickView = state.quickViews?.find((each) => String(each.id) === String(id))
  const kept = quickView?.query == null ? [...rows] : rows.filter(state.matchesQuick ?? (() => true))
  const oldest = quickView?.order === 'oldest' && state.newestOnly !== true
  return { messages: oldest ? kept.reverse() : kept, order: oldest ? 'oldest' : 'newest' }
}

/** The view routes over `state.savedViews`, as `docs/requirements/mail-client.md` (*Views*) words them. */
function viewRoutes(state: FakeMailState, url: URL, init?: RequestInit): Response | null {
  const match = /^\/api\/v1\/mail\/views(?:\/([^/]+))?(\/messages)?$/.exec(url.pathname)
  if (match === null) {
    return null
  }
  const views = (state.savedViews ??= [])
  const method = init?.method ?? 'GET'
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  const numbered = (kept: SavedView[]): SavedView[] => {
    state.savedViews = kept.map((view, position) => ({ ...view, position }))
    return state.savedViews
  }
  const taken = (name: unknown, id?: number): boolean => views.some((view) => view.name === name && view.id !== id)
  const [, key, messages] = match
  if (key === undefined) {
    if (method === 'POST') {
      if (taken(body['name'])) {
        return refuse(409, 'view_name_taken')
      }
      const view: SavedView = {
        id: Math.max(0, ...views.map((each) => each.id)) + 1,
        name: String(body['name']),
        sources: (body['sources'] as SavedView['sources'] | undefined) ?? null,
        query: (body['query'] as string | undefined) ?? null,
        subfolders: body['subfolders'] === true,
        position: views.length,
      }
      views.push(view)
      return json(201, view)
    }
    return json(200, { views })
  }
  if (key === 'order' && method === 'PUT') {
    const ids = body['view_ids'] as number[]
    return json(200, { views: numbered(ids.map((id) => views.find((view) => view.id === id)).filter((view) => view !== undefined)) })
  }
  const view = views.find((each) => String(each.id) === key)
  if (messages !== undefined) {
    const page = state.viewPages?.[key]
    if (page !== undefined) {
      return json(200, page)
    }
    if (key !== 'all_inboxes' && !isRoleView(key) && view === undefined) {
      return notFound()
    }
    const grouped = url.searchParams.get('group') === 'thread'
    if (view?.query != null) {
      const result = state.searchResult ?? { messages: [], next_cursor: null, failures: [] }
      return json(200, { ...result, ...(grouped ? byConversation(state, result.messages) : {}), not_indexed: [] })
    }
    const deep = url.searchParams.get('subfolders') === 'true'
    const role = isRoleView(key) ? ROLE_VIEWS[key] : null
    const sources =
      view?.sources ??
      (role !== null
        ? state.accounts.flatMap((account) =>
            (state.folders[account] ?? []).filter((each) => each.role === role).map(({ path }) => ({ account_id: account, folder: path })),
          )
        : null) ??
      state.accounts.flatMap((account) =>
        ['INBOX', ...(deep ? (state.folders[account] ?? []).filter(({ path }) => path.startsWith('INBOX/')).map(({ path }) => path) : [])].map(
          (folder) => ({ account_id: account, folder }),
        ),
      )
    const only = (name: string): boolean => url.searchParams.get(name) === 'true'
    const rows = sources
      .flatMap((source) => state.messages[`${String(source.account_id)}/${source.folder}`] ?? [])
      .filter(
        (row) =>
          (!only('unread') || !row.flags.seen) &&
          (!only('flagged') || row.flags.flagged) &&
          (!only('has_attachment') || row.has_attachments),
      )
      .sort((a, b) => uidOf(b) - uidOf(a))
    const { messages: shown, order } = quickly(state, url.searchParams.get('quick_view'), rows)
    return json(200, { messages: shown, ...(grouped ? byConversation(state, shown) : {}), order, next_cursor: null, failures: [], not_indexed: [] })
  }
  if (view === undefined) {
    return notFound()
  }
  if (method === 'PATCH') {
    if (taken(body['name'], view.id)) {
      return refuse(409, 'view_name_taken')
    }
    if (typeof body['name'] === 'string') {
      view.name = body['name']
    }
    // Folders and a search given together are the view, either alone the view's both.
    if (body['sources'] !== undefined || body['query'] !== undefined) {
      view.sources = (body['sources'] as SavedView['sources'] | undefined) ?? null
      view.query = (body['query'] as string | undefined) ?? null
      view.subfolders = body['subfolders'] === true
    }
    return json(200, view)
  }
  if (method === 'DELETE') {
    numbered(views.filter((each) => each !== view))
    return new Response(null, { status: 204 })
  }
  return null
}

/**
 * A fake mail API over `state`: `/api/v1/accounts`, the `/api/v1/mail` routes and the index's age limit. A cursor is
 * `"before:<uid>"`, the uid of the last item shown, as opaque to the client as the real ones and,
 * like mailroom-core's, it goes on below that uid whether or not that message is still there.
 */
export function stubMailApi(state: FakeMailState): Mock {
  const respond = (url: URL, init?: RequestInit): Response => {
    const path = url.pathname
    const query = url.searchParams
    if (path === '/api/v1/auth/me/inbox-subfolders') {
      if (state.failSave === true) {
        return json(500, { detail: 'Server error' })
      }
      const { inbox_subfolders } = JSON.parse(init?.body as string) as { inbox_subfolders: boolean }
      return json(200, { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: false, inbox_subfolders, undo_send_seconds: 10 })
    }
    if (path === '/api/v1/auth/me/shown-views') {
      if (state.failSave === true) {
        return json(500, { detail: 'Server error' })
      }
      const { shown_views } = JSON.parse(init?.body as string) as { shown_views: string[] }
      return json(200, { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: false, shown_views, undo_send_seconds: 10 })
    }
    if (path === '/api/v1/auth/me/appearance' && init?.method === 'PUT') {
      if (state.failSave === true) {
        return json(500, { detail: 'Server error' })
      }
      const change = JSON.parse(init.body as string) as object
      return json(200, { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: false, undo_send_seconds: 10, appearance: { ...DEFAULT_APPEARANCE, ...change } })
    }
    if (path === '/api/v1/mail/events/interest' && init?.method === 'POST') {
      return state.streamGone === true
        ? json(404, { detail: { code: 'stream_not_found', message: 'That live update stream is not open here.' } })
        : new Response(null, { status: 204 })
    }
    if (path === '/api/v1/suggestions') {
      return json(200, state.suggestions ?? [])
    }
    const offered = /^\/api\/v1\/suggestions\/(\d+)\/offered$/.exec(path)
    if (offered !== null && init?.method === 'POST') {
      const found = state.suggestions?.find((each) => each['id'] === Number(offered[1]))
      if (found === undefined) {
        return notFound()
      }
      const claimed = found['offered'] !== true && state.offeredElsewhere !== true
      found['offered'] = true
      return json(200, { claimed })
    }
    if (path === '/api/v1/mail/refresh' && init?.method === 'POST') {
      return json(202, { refresh_id: state.refreshing === null ? null : REFRESH_ID })
    }
    if (path === `/api/v1/mail/refresh/${REFRESH_ID}`) {
      const left = state.refreshing ?? 0
      state.refreshing = Math.max(0, left - 1)
      return json(200, { running: left > 0 })
    }
    if (path === '/api/v1/accounts') {
      return json(
        200,
        state.accounts.map((id) => {
          const endpoint = { host: `imap.${String(id)}.example`, port: 993, tls: 'implicit' }
          return {
            id,
            name: state.names?.[id]?.name ?? ACCOUNT_NAMES[id] ?? null,
            handled: state.handled?.[String(id)] ?? 'keyword:$MailroomHandled',
            display_name: state.names?.[id]?.name ?? ACCOUNT_NAMES[id] ?? `me@${String(id)}.example`,
            colour: state.names?.[id]?.colour ?? null,
            authserv_id: null,
            login: `me@${String(id)}.example`,
            send_mode: state.sendModes?.[id] ?? 'drafts',
            imap: endpoint,
            smtp: endpoint,
            identities: state.identities?.[id] ?? [],
            auto_approve: [],
            has_password: true,
            run_filters: state.runFilters?.[id] ?? false,
            attachment_max_mb: state.attachmentMaxMb ?? 10,
            max_recipients: state.maxRecipients ?? 10,
          }
        }),
      )
    }
    if (path === '/api/v1/accounts/keywords') {
      return json(
        200,
        state.accounts.map((id) => ({ account_id: id, keywords: state.keywords?.[id] ?? null })),
      )
    }
    const signed = /^\/api\/v1\/accounts\/(\d+)\/signatures(?:\/(\d+))?$/.exec(path)
    if (signed !== null) {
      const id = Number(signed[1])
      const kept = state.signatures?.[id] ?? {}
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return json(
          200,
          (state.identities?.[id] ?? []).map(({ address }) => ({ address, signatures: kept[address] ?? [] })),
        )
      }
      const all = Object.values(kept).flat()
      const one = Number(signed[2] ?? Math.max(0, ...all.map((each) => each.id)) + 1)
      const change = method === 'DELETE' ? null : (JSON.parse(init?.body as string) as SignatureChange & { address?: string })
      const address = change?.address ?? Object.keys(kept).find((each) => kept[each]?.some((signature) => signature.id === one)) ?? ''
      const others = (kept[address] ?? []).filter((each) => each.id !== one)
      if (change === null) {
        state.signatures = { ...state.signatures, [id]: { ...kept, [address]: others } }
        return new Response(null, { status: 204 })
      }
      if (others.some((each) => each.name.toLowerCase() === change.name.toLowerCase())) {
        return json(409, { detail: { code: 'signature_name_taken', message: 'taken' } })
      }
      const { name, html } = change
      const saved = { id: one, name, html, text: html.replace(/<[^>]*>/g, ''), default: change.default }
      const rest = change.default ? others.map((each) => ({ ...each, default: false })) : others
      const listed = [...rest, saved].sort((left, right) => left.id - right.id)
      state.signatures = { ...state.signatures, [id]: { ...kept, [address]: listed } }
      return json(method === 'POST' ? 201 : 200, saved)
    }
    const away = /^\/api\/v1\/accounts\/(\d+)\/vacation$/.exec(path)
    if (away !== null) {
      const id = Number(away[1])
      if (init?.method === 'PUT') {
        const change = JSON.parse(init.body as string) as VacationChange
        const text = change.html.replace(/<[^>]*>/g, '')
        state.vacations = { ...state.vacations, [id]: { ...change, text, answering: change.enabled && change.starts_on === null, indexed: state.vacationIndexed ?? true } }
      }
      return json(200, state.vacations?.[id] ?? OFF_VACATION)
    }
    const indexed = indexRoutes(state, url, init) ?? notificationRoutes(state, url, init) ?? viewRoutes(state, url, init)
    if (indexed !== null) {
      return indexed
    }
    const composed = composeRoutes(state, url, init)
    if (composed !== null) {
      return composed
    }
    const quickView = quickViewRoutes(state, url, init)
    if (quickView !== null) {
      return quickView
    }
    const folderWrite = folderRoutes(state, url, init)
    if (folderWrite !== null) {
      return folderWrite
    }
    let match = /^\/api\/v1\/mail\/accounts\/([^/]+)\/(folders|messages)$/.exec(path)
    if (match !== null) {
      const account = Number(match[1])
      if (!state.accounts.includes(account)) {
        return notFound()
      }
      if (match[2] === 'folders') {
        return json(200, { account_id: account, folders: (state.folders[account] ?? []).map(listedFolder) })
      }
      const folder = query.get('folder') ?? 'INBOX'
      const own = state.messages[`${String(account)}/${folder}`]
      // With its subfolders: every folder under it ('/' as delimiter) merged, by UID.
      const all =
        own !== undefined && query.get('subfolders') === 'true'
          ? Object.entries(state.messages)
              .filter(([key]) => key === `${String(account)}/${folder}` || key.startsWith(`${String(account)}/${folder}/`))
              .flatMap(([, items]) => items)
              .sort((a, b) => uidOf(b) - uidOf(a))
          : own
      if (all === undefined) {
        return json(404, { detail: { code: 'mailbox_missing', message: 'That folder does not exist.' } })
      }
      const limit = Number(query.get('limit') ?? '25')
      const cursor = query.get('cursor')
      const before = cursor === null ? Number.POSITIVE_INFINITY : Number(cursor.slice('before:'.length))
      const quick = query.get('quick_view')
      if (quick !== null && state.quickViews?.some((each) => String(each.id) === quick) !== true) {
        return refuse(404, 'quick_view_not_found')
      }
      const { messages: after, order } = quickly(state, quick, all.filter((item) => uidOf(item) < before))
      // By conversation: a page of their latest messages.
      const grouped = query.get('group') === 'thread' ? byConversation(state, after) : null
      const rest = grouped?.messages ?? after
      const shown = rest.slice(0, limit)
      const last = shown[shown.length - 1]
      return json(200, {
        messages: shown,
        next_cursor: rest.length > limit && last !== undefined ? `before:${String(uidOf(last))}` : null,
        failures: [],
        order,
        ...(grouped === null ? {} : { conversations: grouped.conversations?.slice(0, limit) }),
      })
    }
    const filtersAnswer = filterRoutes(state, path, init)
    if (filtersAnswer !== null) {
      return filtersAnswer
    }
    const savedText = savedTextRoutes(state, url, init)
    if (savedText !== null) {
      return savedText
    }
    const tagged = tagRoutes(state, url, init)
    if (tagged !== null) {
      return tagged
    }
    match = /^\/api\/v1\/mail\/messages\/(move|move-to-account|archive|junk|trash|flag|tag)$/.exec(path)
    if (match !== null && init?.method === 'POST' && typeof init.body === 'string') {
      return organize(state, match[1] ?? '', JSON.parse(init.body) as Parameters<typeof organize>[2])
    }
    if (path === '/api/v1/mail/messages/count' || path === '/api/v1/mail/messages/bulk') {
      const asked = JSON.parse(init?.body as string) as { quick_view?: number; quick_view_query?: string | null }
      const quickView = state.quickViews?.find((each) => each.id === asked.quick_view)
      if (quickView !== undefined && quickView.query !== asked.quick_view_query) {
        return refuse(409, 'quick_view_changed')
      }
      return matchingRoutes(state, path.endsWith('bulk'), JSON.parse(init?.body as string) as { expected?: number; action?: { kind: string } })
    }
    if (path === '/api/v1/mail/addresses' && init?.method === 'POST') {
      const { q } = JSON.parse(init.body as string) as { q: string }
      const prefix = q.toLowerCase()
      const starts = (each: SuggestedAddress): boolean =>
        [each.address, ...each.name.split(/\s+/)].some((word) => word.toLowerCase().startsWith(prefix))
      return json(200, { addresses: (state.addressBook ?? []).filter(starts).slice(0, 10) })
    }
    if (path === '/api/v1/mail/sender-views' && init?.method === 'POST') {
      // The From's mail opens in `view` from now on, each of its views with HTML says so.
      const { ref, view: chosen } = JSON.parse(init.body as string) as { ref: string; view: 'html' | 'text' }
      const address = state.views[ref]?.from?.address
      if (address === undefined) {
        return notFound()
      }
      for (const each of Object.values(state.views)) {
        if (each.from?.address === address && each.has_html) {
          each.preferred_view = chosen
        }
      }
      return json(200, { address, view: chosen })
    }
    if (path === '/api/v1/mail/remote-senders' && init?.method === 'POST') {
      // Remembered when DMARC passed for the message's From; its views then say so.
      const { ref } = JSON.parse(init.body as string) as { ref: string }
      const view = state.views[ref]
      if (view === undefined) {
        return notFound()
      }
      const address = view.from?.address
      if (!view.authentication.dmarc_pass || address === undefined) {
        return json(400, refusal(400, 'sender_not_verified').body)
      }
      for (const each of Object.values(state.views)) {
        if (each.from?.address === address && each.authentication.dmarc_pass) {
          each.remote_trusted = true
        }
      }
      return json(201, { address, created_at: '2026-11-19T10:00:00+00:00' })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/mute$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      const view = state.views[decodeURIComponent(match[1] ?? '')]
      if (view === undefined) {
        return notFound()
      }
      const muted = (state.muted ??= [])
      const ref = view.ref
      const mutedBy = (state.mutedBy ??= {})
      const conversation = state.conversations?.find((refs) => refs.includes(ref)) ?? [ref]
      const joined = muted.find((each) => conversation.some((other) => mutedBy[other] === each.id))
      if (joined !== undefined) {
        mutedBy[ref] = joined.id
        return json(201, joined)
      }
      const thread: MutedThread = {
        id: Math.max(0, ...muted.map((each) => each.id)) + 1,
        account_id: view.account_id,
        ids: 1,
        gmail: false,
        run_filters: state.runFilters?.[view.account_id] ?? false,
        created_at: '2026-11-19T10:00:00+00:00',
      }
      muted.push(thread)
      mutedBy[ref] = thread.id
      return json(201, thread)
    }
    match = /^\/api\/v1\/mail\/muted\/(\d+)$/.exec(path)
    if (match !== null && init?.method === 'DELETE') {
      const before = state.muted ?? []
      state.muted = before.filter((thread) => thread.id !== Number(match?.[1]))
      return state.muted.length === before.length
        ? json(404, { detail: { code: 'not_found', message: 'No such muted thread' } })
        : new Response(null, { status: 204 })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/snooze$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      const view = state.views[decodeURIComponent(match[1] ?? '')]
      if (view === undefined) {
        return notFound()
      }
      const snoozes = (state.snoozes ??= [])
      if (snoozes.some((each) => each.subject === view.subject && each.account === view.account_id)) {
        return refuse(409, 'already_snoozed')
      }
      const { until } = JSON.parse(init.body as string) as { until: string }
      const snoozed: Snooze = {
        snooze_id: String(nextUid++),
        account: view.account_id,
        subject: view.subject,
        sender: view.from?.address ?? null,
        folder: view.folder,
        until,
        code: null,
      }
      snoozes.push(snoozed)
      const key = `${String(view.account_id)}/${view.folder}`
      state.messages[key] = (state.messages[key] ?? []).filter((item) => item.ref !== view.ref)
      return json(201, snoozed)
    }
    if (path === '/api/v1/mail/snoozes') {
      return json(200, { snoozes: state.snoozes ?? [] })
    }
    match = /^\/api\/v1\/mail\/snoozes\/([^/]+)\/wake$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      const snoozed = state.snoozes?.find((each) => each.snooze_id === decodeURIComponent(match?.[1] ?? ''))
      if (snoozed === undefined) {
        return notFound()
      }
      state.snoozes = state.snoozes?.filter((each) => each !== snoozed)
      return json(200, { ...snoozed, until: '2026-11-22T10:00:00+00:00' })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/unsubscribe$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      // Posted when the read said it would be, as the server checks it again.
      const view = state.views[decodeURIComponent(match[1] ?? '')]
      if (view === undefined) {
        return notFound()
      }
      if (!view.one_click_unsubscribe) {
        return refuse(400, 'unsubscribe_not_signed')
      }
      return json(200, { outcome: 'ok', status: 200, list_id: view.headers.mailing_list?.id ?? null })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/invite\/answer$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      const ref = decodeURIComponent(match[1] ?? '')
      const body = JSON.parse(init.body as string) as { answer: string; answer_id: string }
      if (state.views[ref]?.invite?.answers_as == null) {
        return refuse(400, 'invalid_argument')
      }
      state.invitesAnswered = [...(state.invitesAnswered ?? []), { ref, ...body }]
      return json(202, { send_id: startedSend(state, body.answer_id) })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/receipt(\/decline)?$/.exec(path)
    if (match !== null && init?.method === 'POST') {
      const ref = decodeURIComponent(match[1] ?? '')
      if (state.views[ref]?.receipt == null) {
        return refuse(400, 'invalid_argument')
      }
      const sent = match[2] === undefined
      state.receiptsAnswered = [...(state.receiptsAnswered ?? []), { ref, sent }]
      return sent ? json(202, { send_id: startedSend(state, `receipt/${ref}`) }) : json(200, { answer: 'declined' })
    }
    if (path === '/api/v1/mail/search') {
      const found = state.searchResult ?? { messages: [], next_cursor: null, failures: [] }
      const { group, quick_view: quick } = JSON.parse(init?.body as string) as { group?: string; quick_view?: number }
      const result = { ...found, ...quickly(state, quick, found.messages) }
      return json(200, group === 'thread' ? { ...result, ...byConversation(state, result.messages) } : result)
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/thread$/.exec(path)
    if (match !== null) {
      const ref = decodeURIComponent(match[1] ?? '')
      const key = state.threads?.[ref] ?? ref
      const rows = Object.values(state.messages)
        .flat()
        .filter((item) => (state.threads?.[item.ref] ?? item.ref) === key)
        .sort((a, b) => uidOf(b) - uidOf(a))
      return rows.length === 0 ? notFound() : json(200, { messages: rows, next_cursor: null, failures: [] })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)\/html(\/check)?$/.exec(path)
    if (match !== null) {
      const ref = decodeURIComponent(match[1] ?? '')
      const view = state.views[ref]
      if (view?.has_html !== true && state.drafts?.some((each) => each.ref === ref && each.designed) !== true) {
        return notFound()
      }
      if (match[2] !== undefined) {
        const held = url.searchParams.get('remote') === 'held'
        if (held && state.heldGone?.includes(ref) === true) {
          return json(409, refusal(409, 'images_not_held').body)
        }
        return new Response(null, { status: 204 })
      }
      return new Response('<!doctype html><p>HTML</p>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    }
    match = /^\/api\/v1\/mail\/messages\/([^/]+)$/.exec(path)
    if (match !== null) {
      const view = state.views[decodeURIComponent(match[1] ?? '')]
      if (view === undefined) {
        return notFound()
      }
      const { quoted, ...rest } = view
      const text = query.get('include_quoted') === 'true' && quoted !== undefined ? quoted : rest.text
      const offset = Number(query.get('offset') ?? '0')
      return json(200, { ...rest, text: offset === 0 ? text : { ...text, content: text.content.slice(offset) } })
    }
    return json(404, { detail: 'Not Found' })
  }
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, 'http://mailroom.test')
    const request = `${init?.method ?? 'GET'} ${url.pathname}`
    const held = state.hold?.(request, typeof init?.body === 'string' ? JSON.parse(init.body) : null)
    if (held !== undefined) {
      await held
    }
    const refused = state.refuse?.[`${request}${url.search}`] ?? state.refuse?.[request]
    if (refused !== undefined) {
      return json(refused.status, refused.body)
    }
    const answer = respond(url, init)
    if (state.lose?.(request) === true) {
      throw new TypeError('Failed to fetch')
    }
    return answer
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** A draft of the fake's, with the fields a test cares about. */
export function fakeDraft(account: AccountId, uid: number, fields: Partial<Draft> = {}): Draft {
  return {
    ref: fakeRef(account, 'Drafts', uid),
    account,
    compose_id: `00000000-0000-4000-8000-${String(uid).padStart(12, '0')}`,
    from: null,
    to: [],
    cc: [],
    bcc: [],
    subject: `Draft ${String(uid)}`,
    text: `Text of draft ${String(uid)}`,
    html: null,
    answers: null,
    forwards: null,
    asks_receipt: false,
    lossy: false,
    designed: false,
    parts: [],
    inline: [],
    send: null,
    scheduled: null,
    ...fields,
  }
}

/** Each save's `draft` part and the names of the files it carried, in order. */
export function savesOf(fetchMock: Mock): { fields: DraftFields; files: string[]; keepalive: boolean }[] {
  return fetchMock.mock.calls
    .filter(([callPath, init]) => {
      const { pathname } = new URL(callPath as string, 'http://mailroom.test')
      return pathname === '/api/v1/mail/drafts' && (init as RequestInit | undefined)?.method === 'POST' && !(callPath as string).includes('convert=')
    })
    .map(([, init]) => {
      const { body, keepalive } = init as RequestInit
      const form = body as FormData
      return {
        fields: draftFieldsOf(form),
        files: (form.getAll('files[]') as File[]).map((file) => file.name),
        keepalive: keepalive === true,
      }
    })
}

/** The HTML of each switch to plain text the server was asked for, in order. */
export function plainTextsAsked(fetchMock: Mock): string[] {
  return fetchMock.mock.calls
    .filter(([callPath]) => new URL(callPath as string, 'http://mailroom.test').searchParams.get('convert') === 'text')
    .map(([, init]) => ((init as RequestInit).body as FormData).get('html') as string)
}

/** The JSON bodies of the POST requests to `path`, in order. */
export function bodiesTo(fetchMock: Mock, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([callPath]) => new URL(callPath as string, 'http://mailroom.test').pathname === path)
    .map(([, init]) => {
      const body = (init as RequestInit | undefined)?.body
      return typeof body === 'string' ? (JSON.parse(body) as unknown) : null
    })
}

/** The query strings of the GET requests to `path`, in order. */
export function queriesTo(fetchMock: Mock, path: string): URLSearchParams[] {
  return fetchMock.mock.calls
    .map(([callPath]) => new URL(callPath as string, 'http://mailroom.test'))
    .filter((url) => url.pathname === path)
    .map((url) => url.searchParams)
}
