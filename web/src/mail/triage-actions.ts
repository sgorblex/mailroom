import { use, useEffect } from 'react'

import { AccountsContext, useAccountHandled, useCannotKeepHandled } from '@/accounts/accounts-context.ts'
import { isHandledLabel } from '@/accounts/handled.ts'
import type { AccountId } from '@/api/accounts.ts'
import type { MailFolder, MoveRemoval } from '@/api/mail.ts'
import { useConnection } from '@/lib/connection.ts'

import { useTagging } from './tag-context.ts'
import { isHandled, isSameFolder, loadedFolders, OpenMessageContext, roleFolder, useTriage, type Action, type Target } from './triage-context.ts'

/** The actions the toolbars and the shortcuts offer for the current targets; `null` is not offered. */
export interface TriageActions {
  targets: Target[]
  /**
   * How many messages they stand for when every one the list or search matches is selected:
   * a flag change, a move or a trash then asks to confirm that count and acts on them all.
   */
  matching: number | null
  archive: (() => void) | null
  /** Report spam: to the Junk folder, where every target's account has one. */
  junk: (() => void) | null
  trash: (() => void) | null
  /** Star, or unstar when every target is starred: `flagged` is what it sets. */
  star: { flagged: boolean; run: () => void } | null
  /**
   * Mark Handled, or clear the mark when every target has it: `handled` is what it sets.
   * `unsupported` when a target's account cannot keep it: offered greyed out, and not to be run.
   */
  handled: { handled: boolean; unsupported: boolean; run: () => void } | null
  /** Mark read when a target is unread, else mark unread: `seen` is what it sets. */
  read: { seen: boolean; run: () => void } | null
  markUnread: (() => void) | null
  /**
   * With every matching message selected, the loaded rows do not tell which way a flag change
   * goes: star, Handled and read then set, and these clear (`null` otherwise).
   */
  unstar: (() => void) | null
  unmarkHandled: (() => void) | null
  /** The folders to move to: the account's selectable ones, without Drafts, Sent and the folder they are in. */
  moveChoices: MailFolder[] | null
  move: (folder: MailFolder) => void
  /**
   * The user's other accounts, none of which holds a target, to move to; `null` when there is none,
   * or when such a move cannot be done: offline, or on every matching message.
   */
  otherAccounts: AccountId[] | null
  moveToAccount: (account: AccountId, folder: MailFolder, removal: MoveRemoval) => void
  /** Opens the picker of tags on the targets, inside the mail screen. */
  tag: (() => void) | null
  /** Mailroom cannot be reached: only the actions queued on the device can run (`MailAction.offline`). */
  offline: boolean
}

/** Nothing to act on. */
export const NO_TRIAGE_ACTIONS: TriageActions = {
  targets: [],
  matching: null,
  archive: null,
  junk: null,
  trash: null,
  star: null,
  handled: null,
  read: null,
  markUnread: null,
  unstar: null,
  unmarkHandled: null,
  moveChoices: null,
  move: () => undefined,
  otherAccounts: null,
  moveToAccount: () => undefined,
  tag: null,
  offline: false,
}

/** Where a message may be moved to in an account: a selectable folder other than Drafts and Sent. */
export function movableInto(folder: MailFolder): boolean {
  return folder.selectable && folder.role !== 'drafts' && folder.role !== 'sent'
}

/**
 * The actions on `of`, by default what the keys act on (the selection, else the open message,
 * or every message matching when they are selected).
 */
export function useTriageActions(of?: Target[]): TriageActions {
  const triage = useTriage()
  const { flagsOf, loadFolders, setBulk } = triage
  // Read only for the keys' targets: a row's own actions do not draw again as messages open.
  const open = of === undefined ? use(OpenMessageContext) : null
  const targets = of ?? (triage.selection.size > 0 ? [...triage.selection.values()] : open === null ? [] : [open])
  const matching = of === undefined && triage.selection.size > 0 ? triage.matching : null
  const run = (action: Action, on: Target[]): Promise<void> => {
    if (matching !== null && (action.kind === 'flag' || action.kind === 'move' || action.kind === 'trash')) {
      setBulk(action)
      return Promise.resolve()
    }
    return triage.run(action, on)
  }
  const tagging = useTagging()
  const handledOf = useAccountHandled()
  const cannotKeep = useCannotKeepHandled()
  const known = use(AccountsContext)
  const accounts = [...new Set(targets.map((target) => target.account_id))]
  const accountsKey = JSON.stringify(accounts)

  useEffect(() => {
    for (const account of JSON.parse(accountsKey) as AccountId[]) {
      loadFolders(account, false)
    }
  }, [accountsKey, loadFolders])

  const foldersOf = (account: AccountId): MailFolder[] | undefined => loadedFolders(triage.folders[account])
  const outside = (role: 'archive' | 'junk' | 'trash'): Target[] =>
    targets.filter((target) => {
      const where = roleFolder(foldersOf(target.account_id), role)?.path
      return where === undefined || !isSameFolder(target.folder, where)
    })

  const offline = useConnection() === 'offline'
  if (targets.length === 0) {
    return offline ? { ...NO_TRIAGE_ACTIONS, offline } : NO_TRIAGE_ACTIONS
  }

  const canMoveTo = (role: 'archive' | 'junk'): boolean =>
    accounts.every((account) => roleFolder(foldersOf(account), role) !== undefined) && outside(role).length > 0
  const both = matching !== null
  const flagged = both || !targets.every((target) => flagsOf(target).flagged)
  const handled = both || !targets.every((target) => isHandled(flagsOf(target), handledOf(target.account_id)))
  const handledUnsupported = accounts.some(cannotKeep)
  const seen = both || targets.some((target) => !flagsOf(target).seen)
  const [account] = accounts
  const folders = accounts.length === 1 && account !== undefined ? foldersOf(account) : undefined
  const sources = [...new Set(targets.map((target) => target.folder))]
  const others = triage.accounts.filter((each) => !accounts.includes(each))
  const [source] = sources
  return {
    targets,
    matching: matching?.total ?? null,
    archive: canMoveTo('archive') ? () => void run({ kind: 'archive' }, targets) : null,
    junk: canMoveTo('junk') ? () => void run({ kind: 'junk' }, targets) : null,
    trash: outside('trash').length > 0 ? () => void run({ kind: 'trash' }, targets) : null,
    star: { flagged, run: () => void run({ kind: 'flag', change: { flagged } }, targets) },
    handled: {
      handled,
      unsupported: handledUnsupported,
      run: () => void run({ kind: 'flag', change: { handled: handled } }, targets),
    },
    read: { seen, run: () => void run({ kind: 'flag', change: { seen } }, targets) },
    markUnread: () => void run({ kind: 'flag', change: { seen: false } }, targets),
    unstar: both ? () => void run({ kind: 'flag', change: { flagged: false } }, targets) : null,
    unmarkHandled: both ? () => void run({ kind: 'flag', change: { handled: false } }, targets) : null,
    moveChoices:
      folders?.filter(
        (folder) =>
          movableInto(folder) &&
          !isHandledLabel(known?.find((each) => each.id === account), folder.path) &&
          !(sources.length === 1 && source !== undefined && isSameFolder(folder.path, source)),
      ) ?? null,
    move: (folder) => void run({ kind: 'move', folder }, targets),
    otherAccounts: others.length > 0 && !offline && matching === null ? others : null,
    moveToAccount: (to, folder, removal) => void run({ kind: 'moveToAccount', account: to, folder, removal }, targets),
    tag:
      tagging === undefined
        ? null
        : () => {
            tagging.pick(targets)
          },
    offline,
  }
}
