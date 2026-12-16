import { createContext, useContext, useEffect } from 'react'
import { useQuery, type QueryObserverResult } from '@tanstack/react-query'

import type { HandledMark } from '@/accounts/handled.ts'
import type { AccountId } from '@/api/accounts.ts'
import type { FlagChange, FolderRole, MailAddress, MailFolder, MatchScope, MessageItem, MoveRemoval } from '@/api/mail.ts'

import { foldersQuery } from './queries.ts'

export interface Flags {
  seen: boolean
  flagged: boolean
  handled: boolean
}

/**
 * Whether flags, of a message or of a row standing for a conversation, are Handled: where that is
 * the star, as starred.
 */
export function isHandled(flags: Flags, mark: HandledMark): boolean {
  return mark.kind === 'star' ? flags.flagged : flags.handled
}

/** `change` with what it also sets: where Handled is the star, each sets the other. */
export function linkedChange(change: FlagChange, mark: HandledMark): FlagChange {
  if (mark.kind !== 'star') {
    return change
  }
  const starred = change.flagged ?? change.handled
  return starred === undefined ? change : { ...change, flagged: starred, handled: starred }
}

/**
 * What an action needs of a message: where it is (and the folder its row was listed under, where
 * an action on a Gmail row acts), and its flags as the list or view read them; its sender, where
 * known, for the filter Report spam offers. A row of a grouped list stands for its
 * `conversation`: an action takes every message of it.
 */
export type Target = Pick<MessageItem, 'ref' | 'account_id' | 'folder' | 'listed_folder' | 'conversation'> & {
  flags: Flags
  from?: MailAddress | null
  /** The ids of the user's tags it holds, as read; a conversation's row, its latest message's. */
  tags?: readonly number[]
}

export type Action =
  | { kind: 'archive' }
  | { kind: 'junk' }
  | { kind: 'trash' }
  | { kind: 'move'; folder: MailFolder }
  | { kind: 'moveToAccount'; account: AccountId; folder: MailFolder; removal: MoveRemoval }
  | { kind: 'flag'; change: FlagChange }

/** Every message the list or search matches is selected, not only the loaded rows: `total` of them. */
export interface Matching {
  scope: MatchScope
  total: number
}

/** What a bulk action does to every matching message: a flag change, a move or a trash. */
export type MatchingAction = Extract<Action, { kind: 'flag' | 'move' | 'trash' }>

/** A folder of one of the user's accounts: where a drop moves messages to. */
export interface Destination {
  account: AccountId
  folder: MailFolder
}

export interface Failure {
  account: AccountId
  folder: string
  code: string
  /** How many a move to another account copied but could not remove here: they are in both. */
  inBoth?: number
}

/** One failure line per folder and code. */
export function failureKey(failure: Failure): string {
  return JSON.stringify([failure.account, failure.folder, failure.code, failure.inBoth ?? 0])
}

/**
 * How to take back an action that succeeded: move each source folder's messages back from where
 * they landed (`refs`, the new ones), or set back the flags it changed, per message.
 */
export type Undo =
  | {
      kind: 'move'
      groups: { account: AccountId; folder: string; refs: string[] }[]
      /** The rows the move took off the list, by ref: on Undo, back at once where the list still holds them. */
      left: string[]
    }
  | { kind: 'flag'; accounts: AccountId[]; restores: { change: FlagChange; refs: string[] }[]; before: [string, Flags][] }

/** A sender just reported as spam: the mail screen offers a filter sending their mail to Junk. */
export interface SpamOffer {
  account: AccountId
  address: string
}

/**
 * A trash, archive, move or spam report of rows standing for conversations of several messages
 * whose newest sender is new to them (`latest_from_new_sender`), waiting for the user to say what
 * it takes.
 */
export interface NewSender {
  action: Action
  targets: Target[]
}

/** What the last action did, for the toolbar to word. */
export type Outcome =
  | { kind: 'done'; action: Action; count: number; failures: Failure[] }
  | { kind: 'refused'; action: Action; error: unknown }

export type FolderState =
  | { kind: 'loading' }
  | { kind: 'failed'; error: unknown }
  | { kind: 'loaded'; value: MailFolder[] }

export interface Triage {
  /** The user's accounts, for a move to another of them. */
  accounts: readonly AccountId[]
  folders: Readonly<Record<string, FolderState>>
  /** Loads an account's folders; `fresh` asks again even when they are there (or failed). */
  loadFolders: (account: AccountId, fresh: boolean) => void
  /** A message's flags, with what this screen changed since they were read. */
  flagsOf: (target: Target) => Flags
  /** Refs moved away since the list was read: their rows are gone. */
  removed: ReadonlySet<string>
  selection: ReadonlyMap<string, Target>
  /** Changing the selection, or clearing it, ends this. */
  select: (targets: Target[], selected: boolean) => void
  clearSelection: () => void
  /**
   * Select mode: a click on a row selects or deselects it instead of opening it, and the rows show
   * whether they are. On once started (`setSelectMode`), and while anything is selected; unticking
   * the last selected rows, or a move that takes them away, ends it, as does a new source.
   */
  selectMode: boolean
  /** Starts select mode, or leaves it, the selection cleared. */
  setSelectMode: (on: boolean) => void
  /** Every message the list or search matches is selected (`selectMatching`), or `null`. */
  matching: Matching | null
  selectMatching: (matching: Matching) => void
  /** The bulk action asking for its count to be confirmed, or running, on `matching`. */
  bulk: MatchingAction | null
  setBulk: (action: MatchingAction | null) => void
  /** A bulk action ended, having touched `accounts`: the list and their folders are read again, the selection cleared. */
  bulkDone: (accounts: AccountId[]) => void
  /** How many bulk actions ended here: a list holding rows (`MessageList`'s `holdRows`) lets them go at its next read, as at a refresh. */
  bulkActions: number
  /**
   * The open message as it is now, for code acting later (a key, an answer); what renders it reads
   * `useOpenMessage`, apart, so opening one does not draw again all that reads this.
   */
  openMessage: () => Target | null
  setOpen: (target: Target | null) => void
  /** The list tells the rows it shows, in order, for moving through them by keyboard. */
  setVisible: (rows: Target[]) => void
  visibleRows: () => Target[]
  /** Calls `listener` with the rows each time the list tells them; answers the unsubscribe. */
  subscribeVisible: (listener: (rows: Target[]) => void) => () => void
  outcome: Outcome | null
  dismissOutcome: () => void
  /**
   * The list `source` read `rows` again: their flags as read now replace what this screen changed,
   * and the open message's (whose view was read before) when it is one of them.
   */
  refreshed: (source: string, rows: readonly Target[]) => void
  /** Folders were marked read: their rows drop what this screen marked unread, and the list is read again. */
  folderMarkedRead: (account: AccountId, folders: readonly string[]) => void
  /** The filter offered after a report of spam, until dismissed, undone or another report replaces it. */
  spamOffer: SpamOffer | null
  dismissSpamOffer: () => void
  /**
   * Runs an action on `targets`; `silent` (marking read on open) neither waits for nor reports
   * anything. A move-like one on a conversation whose newest sender is new to it asks first
   * (`newSender`).
   */
  run: (action: Action, targets: Target[], options?: { silent?: boolean }) => Promise<void>
  /** The action asking whether it takes such conversations whole, or `null`. */
  newSender: NewSender | null
  /** `whole`: every message of them; `shown`: of each such conversation the message shown only; `null`: nothing. */
  answerNewSender: (choice: 'whole' | 'shown' | null) => void
  picker: boolean
  setPicker: (open: boolean) => void
  /** The picker of a move to another account; opening one picker closes the other. */
  accountPicker: boolean
  /** Where a drop opened the account picker: on that account's folders, that folder first. */
  accountPickerInto: Destination | null
  setAccountPicker: (open: boolean, into?: Destination) => void
  /**
   * Opens a picker on `row` alone, from its menu: the selection (and select mode) it had comes back
   * if the picker closes without acting.
   */
  openPickerFor: (row: Target, picker: 'move' | 'account') => void
}

export const TriageContext = createContext<Triage | null>(null)

/** The open message, once its view has loaded: its own context, read only where it shows. */
export const OpenMessageContext = createContext<Target | null>(null)

export function useOpenMessage(): Target | null {
  return useContext(OpenMessageContext)
}

export function useTriage(): Triage {
  const triage = useContext(TriageContext)
  if (triage === null) {
    throw new Error('useTriage outside a TriageProvider')
  }
  return triage
}

/** Folder paths compare as IMAP does: INBOX in any case is the inbox. */
export function isSameFolder(a: string, b: string): boolean {
  return a === b || (a.toUpperCase() === 'INBOX' && b.toUpperCase() === 'INBOX')
}

/** The account's folder with `role` that can hold mail: a `\Noselect` one named for a role cannot. */
export function roleFolder(folders: readonly MailFolder[] | undefined, role: FolderRole): MailFolder | undefined {
  return folders?.find((folder) => folder.role === role && folder.selectable)
}

export function loadedFolders(state: FolderState | undefined): MailFolder[] | undefined {
  return state?.kind === 'loaded' ? state.value : undefined
}

const LOADING: FolderState = { kind: 'loading' }
const loadedStates = new WeakMap<MailFolder[], FolderState>()
const failedStates = new WeakMap<Error, FolderState>()

/**
 * The folders query's result as the screen shows it, the same object while it is unchanged: a
 * reload keeps showing the folders until it answers, a retry after a failure shows them loading.
 */
export function folderState({ status, fetchStatus, data, error }: QueryObserverResult<MailFolder[]>): FolderState {
  if (status === 'success') {
    let state = loadedStates.get(data)
    if (state === undefined) {
      state = { kind: 'loaded', value: data }
      loadedStates.set(data, state)
    }
    return state
  }
  if (status === 'error' && fetchStatus === 'idle') {
    let state = failedStates.get(error)
    if (state === undefined) {
      state = { kind: 'failed', error }
      failedStates.set(error, state)
    }
    return state
  }
  return LOADING
}

/** An account's folders, kept in the shared store; `fresh` loads them again on mount (the sidebar's counts). */
export function useAccountFolders(account: AccountId, fresh = false): { state: FolderState; retry: () => void } {
  const { loadFolders } = useTriage()
  const query = useQuery({ ...foldersQuery(account), refetchOnMount: fresh ? 'always' : false, retryOnMount: fresh })
  useEffect(() => {
    loadFolders(account, false)
  }, [account, loadFolders])
  return {
    state: folderState(query),
    retry: () => {
      void query.refetch()
    },
  }
}
