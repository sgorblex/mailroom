import type { AccountId } from '@/api/accounts.ts'
import type { PrefillMode } from '@/api/mail.ts'

import { readMailto, type MailtoFields } from './mailto.ts'

/** What a composer starts from. */
export type ComposeSource =
  | { kind: 'new'; account: AccountId }
  /** A new message as a `mailto:` link asks, Mailroom being the browser's or the system's mail app. */
  | { kind: 'mailto'; account: AccountId; fields: MailtoFields }
  /** `quote`: the text selected in the message, which a reply quotes instead of all of it. */
  | { kind: PrefillMode; account: AccountId; ref: string; quote?: string }
  | { kind: 'draft'; ref: string }
  /** A message of the Outbox, sent while Mailroom could not be reached (`outbox.ts`). */
  | { kind: 'outbox'; composeId: string }
  /** A composer open before a reload: the draft saved under its `compose_id`, if any (or its
   * message in the Outbox). */
  | { kind: 'recover'; account: AccountId; composeId: string }

export interface ComposeSession {
  id: number
  composeId: string
  source: ComposeSource
  /** The `compose` search param it was opened from, if any. */
  param: string | null
}

/** The server's pattern for a `compose_id`, which an agent's draft fills otherwise than ours; a ref holds no dot. */
const KEY = /^([A-Za-z0-9_-]{1,64})\.([1-9][0-9]*)$/

/**
 * The `compose` search param of an open composer. Not a ref, which changes with every save and
 * would be out of date just when a reload needs it. It names the account too: the URL's `account`
 * is the one shown, not necessarily the draft's.
 */
export function composeKey(composeId: string, account: AccountId): string {
  return `${composeId}.${String(account)}`
}

/** The `compose` search param: `new`, a `mailto:` link, a `composeKey`, or the ref of a draft to open. */
export function sourceFromParam(value: string, account: AccountId): ComposeSource {
  if (value === 'new') {
    return { kind: 'new', account }
  }
  const fields = readMailto(value)
  if (fields !== null) {
    return { kind: 'mailto', account, fields }
  }
  const key = KEY.exec(value)
  if (key !== null) {
    return { kind: 'recover', account: key[2] === undefined ? account : Number(key[2]), composeId: key[1] ?? '' }
  }
  return { kind: 'draft', ref: value }
}
