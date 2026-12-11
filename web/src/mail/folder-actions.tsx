import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FolderPen, FolderPlus, FolderX, ListFilter, ListTree, MailOpen } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import type { MailFolder } from '@/api/mail.ts'
import type { MenuItem } from '@/components/ui/menu.tsx'

import { FolderDialogs, type FolderDialog, type FolderDone } from './folder-dialogs.tsx'
import {
  accountDelimiter,
  folderRefusals,
  hasListedSubfolders,
  isWithin,
  listedSubfolders,
  renamedPath,
  type FolderNode,
  type FolderRefusal,
} from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { MARK_READ_CONFIRM_ABOVE, markReadError, markScopeRead, markReadScope, type MarkReadOutcome, type MarkReadScope } from './mark-folder-read.ts'
import { QUICK_VIEWS_KEY, NOTIFICATIONS_KEY, VIEWS_KEY } from './queries.ts'
import { forgetStoredSubfolders, renameStoredSubfolders } from './subfolder-view.ts'
import { isSameFolder, useTriage } from './triage-context.ts'

/** What the last folder action did: said politely, or as an alert while it needs the user. */
/**
 * What an action did: `alert` stays until dismissed, announced at once; `failed` (where `alert`,
 * unless it is a success with a note, `false`) says it went wrong.
 */
export interface Notice {
  text: string
  alert: boolean
  failed?: boolean
}

/**
 * The folders with a quick mark-read under way, by account: shared by every caller (the sidebar's
 * menu, the palette), so that a second ask from either leaves them alone.
 */
const marking = new Set<string>()

function markingKey(accountId: AccountId, path: string): string {
  return `${String(accountId)}\u0000${path}`
}

/**
 * A folder's actions on `accountId`'s `folders`, as its menu and the command palette run them:
 * `act` opens a dialog (`dialog`, to render) or marks a few unread messages read at once. What
 * each did goes to `onNotice` (`null` as the next starts); a folder created or renamed to
 * `onReveal`. A rename or delete of the folder shown (`folder`, listed with its `subfolders` or
 * not) follows it.
 */
export function useFolderActions({
  accountId,
  folders,
  folder,
  subfolders,
  retry,
  onNotice,
  onReveal,
}: {
  accountId: AccountId
  folders: readonly MailFolder[] | undefined
  folder: string | null
  subfolders: boolean
  /** Lists the folders again. */
  retry: () => void
  onNotice: (notice: Notice | null) => void
  onReveal?: (path: string) => void
}): { act: (next: FolderDialog) => void; dialog: ReactNode } {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { folderMarkedRead } = useTriage()
  const [dialog, setDialog] = useState<FolderDialog | null>(null)
  const delimiter = accountDelimiter(folders ?? [])

  function done(result: FolderDone): void {
    setDialog(null)
    // A default quick view changes no folder.
    if (result.kind !== 'defaultQuickView') {
      retry()
    }
    const show = (path: string | null): void => {
      void navigate({
        to: '/mail',
        search: path === null ? { account: accountId } : { account: accountId, folder: path, sub: subfolders },
      })
    }
    switch (result.kind) {
      case 'created':
        onReveal?.(result.path)
        onNotice({ text: t('folderActions.created', { path: result.path }), alert: false })
        break
      case 'renamed': {
        const { answer } = result
        onReveal?.(answer.path)
        renameStoredSubfolders(accountId, answer.folder, answer.path, delimiter)
        // The server moved the desktop-notification choice, the views and the quick views along with the folder.
        void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY })
        void queryClient.invalidateQueries({ queryKey: VIEWS_KEY })
        void queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
        if (folder !== null && isWithin(folder, answer.folder, delimiter)) {
          show(renamedPath(folder, answer.folder, answer.path, delimiter))
        }
        const everyAccount = answer.all_accounts_rule_sets.length
        // Rule sets for all accounts keep the old path, which other accounts may still have.
        const stale = everyAccount > 0 ? ` ${t('folderActions.allAccountsRuleSets', { count: everyAccount })}` : ''
        onNotice(
          !answer.rule_sets_updated
            ? { text: t('folderActions.ruleSetsNotUpdated', { path: answer.path }) + stale, alert: true }
            : {
                text:
                  (answer.rule_sets.length > 0
                    ? t('folderActions.renamedRuleSets', { path: answer.path, count: answer.rule_sets.length })
                    : t('folderActions.renamed', { path: answer.path })) + stale,
                alert: everyAccount > 0,
                // Renamed: the note on the rule sets for all accounts is no failure.
                failed: false,
              },
        )
        break
      }
      case 'deleted':
        forgetStoredSubfolders(accountId, result.path, delimiter)
        void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY })
        void queryClient.invalidateQueries({ queryKey: VIEWS_KEY })
        void queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
        if (folder !== null && isSameFolder(folder, result.path)) {
          show(null)
        }
        onNotice({ text: t('folderActions.deleted', { path: result.path }), alert: false })
        break
      case 'markedRead':
        folderMarkedRead(accountId, result.outcome.done)
        onNotice(markedReadNotice(result.scope, result.outcome))
        break
      case 'defaultQuickView':
        onNotice({
          text:
            result.name === null
              ? t('quickViews.defaultCleared', { name: result.path })
              : t('quickViews.defaultSet', { name: result.path, quickView: result.name }),
          alert: false,
        })
        break
    }
  }

  function markedReadNotice(scope: MarkReadScope, outcome: MarkReadOutcome): Notice {
    const path = scope.folder.path
    const [first] = outcome.failed
    if (first === undefined) {
      const key = scope.subfolders ? 'folderActions.markedReadSubtree' : 'folderActions.markedRead'
      return { text: t(key, { path, count: outcome.marked }), alert: false }
    }
    if (outcome.done.length === 0) {
      return { text: markReadError(t, first.error), alert: true }
    }
    const failed = outcome.failed.map(({ folder: each }) => each.path).join(', ')
    return {
      text: t('folderActions.markedReadPartly', { count: outcome.marked, folders: failed, reason: markReadError(t, first.error) }),
      alert: true,
    }
  }

  function act(next: FolderDialog): void {
    onNotice(null)
    if (next.kind !== 'markRead' || next.scope.unread > MARK_READ_CONFIRM_ABOVE) {
      setDialog(next)
      return
    }
    const { scope } = next
    const paths = scope.folders.map((each) => markingKey(accountId, each.path))
    if (paths.some((path) => marking.has(path))) {
      return
    }
    for (const path of paths) {
      marking.add(path)
    }
    void markScopeRead(accountId, scope)
      .then((outcome) => {
        // Lists the folders again, after a refusal too: one may have changed since.
        done({ kind: 'markedRead', scope, outcome })
      })
      .finally(() => {
        for (const path of paths) {
          marking.delete(path)
        }
      })
  }

  return {
    act,
    dialog:
      dialog !== null && folders !== undefined ? (
        <FolderDialogs
          accountId={accountId}
          folders={folders}
          dialog={dialog}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={done}
          onStale={retry}
        />
      ) : null,
  }
}

const REFUSALS = {
  protected: 'folderActions.protected',
  holdsRole: 'folderActions.holdsRole',
  hasSubfolders: 'folderActions.hasSubfolders',
} as const

/**
 * A folder's menu, as its ⋯ button and the command palette list it: mark all as read (the folder,
 * with its subfolders or both, the user's choice first), list it with its subfolders, its default
 * quick view, a new subfolder, rename or move, delete; each disabled with the reason where the server would refuse it.
 */
export function folderMenuItems(
  t: TFunction,
  node: FolderNode & { folder: MailFolder },
  {
    hierarchy,
    merged,
    markReadSubfolders,
    setSubfolders,
    onAction,
  }: {
    /** The server has subfolders at all. */
    hierarchy: boolean
    /** The folder is listed with its subfolders. */
    merged: boolean
    /** The user's first "Mark all as read" on a folder with subfolders takes them too. */
    markReadSubfolders: boolean
    setSubfolders: (path: string, on: boolean) => void
    onAction: (dialog: FolderDialog) => void
  },
): MenuItem[] {
  const refused = folderRefusals(node)
  const reason = (refusal: FolderRefusal): string | null => (refusal === null ? null : t(REFUSALS[refusal]))
  const subfolder: MenuItem = {
    id: 'newSubfolder',
    label: t('folderActions.newSubfolder'),
    icon: <FolderPlus aria-hidden="true" />,
    onSelect: () => {
      onAction({ kind: 'create', parent: node.folder.path })
    },
  }
  const include: MenuItem = {
    id: 'subfolders',
    label: t('folders.showSubfolders'),
    icon: <ListTree aria-hidden="true" />,
    checked: merged,
    onSelect: () => {
      setSubfolders(node.path, !merged)
    },
  }
  const { folder } = node
  const markRead = (subfolders: boolean, label: string): MenuItem => {
    const scope = markReadScope(node, subfolders)
    return {
      id: subfolders ? 'markReadSubtree' : 'markRead',
      label,
      icon: <MailOpen aria-hidden="true" />,
      disabledReason: scope.unread === 0 ? t('folderActions.noUnread') : null,
      onSelect: () => {
        onAction({ kind: 'markRead', scope })
      },
    }
  }
  // A folder with subfolders offers both, the user's choice first; a level holding only folders, them.
  const withSubfolders = listedSubfolders(node).length > 0
  const markReadItems = !withSubfolders
    ? folder.selectable
      ? [markRead(false, t('folderActions.markRead'))]
      : []
    : !folder.selectable
      ? [markRead(true, t('folderActions.markReadSubtree'))]
      : markReadSubfolders
        ? [markRead(true, t('folderActions.markReadSubtree')), markRead(false, t('folderActions.markReadFolderOnly'))]
        : [markRead(false, t('folderActions.markReadFolderOnly')), markRead(true, t('folderActions.markReadSubtree'))]
  const defaultQuickView: MenuItem = {
    id: 'defaultQuickView',
    label: t('quickViews.defaultMenu'),
    icon: <ListFilter aria-hidden="true" />,
    onSelect: () => {
      onAction({ kind: 'defaultQuickView', folder })
    },
  }
  return [
    ...markReadItems,
    ...(hasListedSubfolders(node) ? [include] : []),
    ...(folder.selectable ? [defaultQuickView] : []),
    // A server without a hierarchy has no subfolders.
    ...(hierarchy ? [subfolder] : []),
    {
      id: 'rename',
      label: t('folderActions.rename'),
      icon: <FolderPen aria-hidden="true" />,
      disabledReason: reason(refused.rename),
      onSelect: () => {
        onAction({ kind: 'rename', folder: node.folder })
      },
    },
    {
      id: 'delete',
      label: t('folderActions.delete'),
      icon: <FolderX aria-hidden="true" />,
      disabledReason: reason(refused.delete),
      destructive: true,
      onSelect: () => {
        onAction({ kind: 'delete', folder: node.folder })
      },
    },
  ]
}
