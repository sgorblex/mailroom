import { useContext, useEffect, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'

import type { Account, AccountId } from '@/api/accounts.ts'
import { MAX_ROW_ACTIONS, ROW_ACTIONS, withRowAction } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { BUILT_IN_VIEWS, type MailFolder, type SavedView, type ViewKey } from '@/api/mail.ts'
import { AuthContext, useAppearance, useMarkReadSubfolders } from '@/auth/auth-context.ts'
import type { MenuItem } from '@/components/ui/menu.tsx'
import { useKeyName } from '@/lib/single-keys.ts'
import type { PaletteGroup, PaletteItem } from '@/palette/palette.ts'
import { usePalette, usePaletteItems } from '@/palette/palette-context.ts'

import { MAIL_ACTIONS, unavailableReason, waiting } from './action-registry.ts'
import { useCompose } from './compose-context.ts'
import { useDraftFilter } from './filter-draft.ts'
import { folderMenuItems, useFolderActions, type Notice } from './folder-actions.tsx'
import type { FolderDialog } from './folder-dialogs.tsx'
import { accountDelimiter, findNode, folderTree } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { useSplitView } from './mail-layout.ts'
import { folderName } from './messages.ts'
import { useMuting } from './mute-context.ts'
import { viewsQuery } from './queries.ts'
import { useUGoesBack } from './reading-pane.ts'
import { useRefresh } from './refresh-context.ts'
import { QUICK_FILTERS } from './route-search.ts'
import { SavedViewActions } from './saved-views.tsx'
import { screenContext, SELECT_MODE_KEY } from './shortcuts.ts'
import { useSnoozing } from './snooze-context.ts'
import { storeSubfolders } from './subfolder-view.ts'
import { useToast } from './toast-context.ts'
import { useTriageActions } from './triage-actions.ts'
import { loadedFolders, useAccountFolders, useOpenMessage, useTriage } from './triage-context.ts'
import { builtInViewName } from './views.ts'

/** The pinned toast of what a folder's or a view's action from the palette did, when it stays. */
const PALETTE_NOTICE = 'palette-notice'

/**
 * What the mail screen gives the command palette, while it is open: the actions on the open or
 * selected messages, select mode, the menu of the folder or saved view shown, the quick filters,
 * the views and lists, every account's folders, the accounts, and which actions message rows show.
 * The dialogs of the folder's and the view's menus live here, so that they open with the folder
 * pane folded or in its drawer; what they did shows as a toast.
 */
export function MailPaletteHost({
  accounts,
  accountId,
  folder,
  subfolders,
  view,
}: {
  accounts: Account[]
  accountId: AccountId
  /** The folder shown, `null` while a search or a view is. */
  folder: string | null
  subfolders: boolean
  view: ViewKey | null
}): ReactElement {
  const palette = usePalette()
  const toast = useToast()
  // What the sidebar would say: a passing toast, or one that stays until dismissed for what the
  // sidebar says as an alert (a rename whose rule sets were not updated, a mark-read cut short).
  // The next action takes it away, as there.
  const notify = (notice: Notice | null): void => {
    toast.pin(PALETTE_NOTICE, null)
    if (notice === null) {
      return
    }
    if (!notice.alert) {
      toast.show({ message: notice.text, tone: 'info' })
      return
    }
    toast.pin(PALETTE_NOTICE, {
      message: notice.text,
      spoken: notice.text,
      tone: notice.failed === false ? 'info' : 'error',
      onDismiss: () => {
        toast.pin(PALETTE_NOTICE, null)
      },
    })
  }
  const { state, retry } = useAccountFolders(accountId)
  const folders = state.kind === 'loaded' ? state.value : undefined
  const folderActions = useFolderActions({ accountId, folders, folder, subfolders, retry, onNotice: notify })
  return (
    <>
      {folderActions.dialog}
      <SavedViewActions accounts={accounts} accountId={accountId} current={view} onNotice={notify}>
        {(viewActions) =>
          palette?.open === true && (
            <MailPaletteItems
              accounts={accounts}
              accountId={accountId}
              folder={folder}
              folders={folders}
              subfolders={subfolders}
              view={view}
              onFolderAction={folderActions.act}
              viewMenu={viewActions.menuItems}
            />
          )
        }
      </SavedViewActions>
    </>
  )
}

/** A menu's items as the palette's entries of `group`, about `detail` (the folder or view). */
function menuEntries(
  items: readonly MenuItem[],
  group: PaletteGroup,
  detail: string,
  keywords: string,
  checkedLabel: string,
): PaletteItem[] {
  return items.map((item) => ({
    // Apart from the folders and views listed (`folder:`, `view:`): a menu's entry is no place.
    id: `${group}-action:${item.id ?? item.label}`,
    group,
    // A choice that is on offers to turn it off.
    label: item.checked === true ? checkedLabel : item.label,
    detail,
    keywords,
    disabledReason: item.disabledReason ?? null,
    run: item.onSelect,
  }))
}

function MailPaletteItems({
  accounts,
  accountId,
  folder,
  folders,
  subfolders,
  view,
  onFolderAction,
  viewMenu,
}: {
  accounts: readonly Account[]
  accountId: AccountId
  folder: string | null
  folders: readonly MailFolder[] | undefined
  subfolders: boolean
  view: ViewKey | null
  onFolderAction: (dialog: FolderDialog) => void
  viewMenu: (view: SavedView) => MenuItem[]
}): null {
  const { t } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const split = useSplitView()
  const actions = useTriageActions()
  const open = useOpenMessage()
  const compose = useCompose()
  const navigate = useNavigate()
  const auth = useContext(AuthContext)
  const { only } = useSearch({ from: '/mail' })
  const savedViews = useQuery(viewsQuery()).data ?? []
  const markReadSubfolders = useMarkReadSubfolders()
  const { loadFolders } = triage

  useEffect(() => {
    for (const account of accounts) {
      loadFolders(account.id, false)
    }
  }, [accounts, loadFolders])

  const draftFilter = useDraftFilter()
  const muting = useMuting()
  const snoozing = useSnoozing()
  const uGoesBack = useUGoesBack()
  const keyName = useKeyName()
  const context = { ...screenContext(triage, open, actions, compose, accountId), draftFilter, muting, snoozing }
  const composing = compose.session !== null
  // On a selection, the triage actions are the Selection's.
  const selecting = triage.selection.size > 0 || triage.matching !== null
  const actionItems = MAIL_ACTIONS.filter(
    (action) =>
      !waiting(action, { composing }) && action.available(context) && (action.listed?.(context) ?? true),
  ).map((action): PaletteItem => {
    const reason = unavailableReason(action, context)
    return {
      id: `action:${action.id}`,
      group: action.group === 'triage' && selecting ? 'selection' : 'actions',
      label: t(action.label(context)),
      // `u` goes back to the list instead while a message is in full view.
      shortcut: action.id === 'markUnread' && uGoesBack ? undefined : keyName(action.shortcut),
      disabledReason: reason === null ? null : t(reason),
      run: () => {
        action.run(context)
      },
    }
  })
  const { busy: refreshing, refresh } = useRefresh()
  const refreshItems: PaletteItem[] = refreshing
    ? []
    : [{ id: 'action:refresh', group: 'actions', label: t('refresh.label'), shortcut: keyName(t('shortcuts.refreshKey')), run: refresh }]

  const rows = triage.visibleRows()
  const selectionItems: PaletteItem[] = [
    {
      id: 'selection:mode',
      group: 'selection',
      label: t(triage.selectMode ? 'palette.selectModeOff' : 'palette.selectModeOn'),
      shortcut: keyName(SELECT_MODE_KEY),
      run: () => {
        triage.setSelectMode(!triage.selectMode)
      },
    },
    {
      id: 'selection:loaded',
      group: 'selection',
      label: t('palette.selectLoaded'),
      disabledReason:
        rows.length === 0
          ? t('palette.noneLoaded')
          : rows.every((row) => triage.selection.has(row.ref))
            ? t('palette.allSelected')
            : null,
      run: () => {
        triage.setSelectMode(true)
        triage.select(triage.visibleRows(), true)
      },
    },
  ]

  const node = folder === null || folders === undefined ? undefined : findNode(folderTree(folders), folder)
  const folderItems =
    node?.folder == null || folders === undefined
      ? []
      : menuEntries(
          folderMenuItems(t, { ...node, folder: node.folder }, {
            hierarchy: accountDelimiter(folders) !== null,
            merged: subfolders,
            markReadSubfolders,
            setSubfolders: (path, on) => {
              storeSubfolders(accountId, path, on)
              void navigate({ to: '/mail', search: { account: accountId, folder: path, sub: on } })
            },
            onAction: onFolderAction,
          }),
          'folder',
          folderName(t, node.folder),
          t('palette.folderKeywords'),
          t('folders.showThisFolderOnly'),
        )
  const savedView = typeof view === 'number' ? savedViews.find((each) => each.id === view) : undefined
  const viewItems =
    savedView === undefined ? [] : menuEntries(viewMenu(savedView), 'view', savedView.name, t('palette.viewKeywords'), '')

  const on = new Set(only)
  const quickItems = QUICK_FILTERS.map((filter): PaletteItem => {
    const name = { filter: t(`search.${filter}`) }
    return {
      id: `quick:${filter}`,
      group: 'list',
      label: on.has(filter) ? t('palette.quickOff', name) : t('palette.quickOn', name),
      run: () => {
        const next = QUICK_FILTERS.filter((each) => (each === filter ? !on.has(each) : on.has(each)))
        void navigate({ to: '/mail', search: (previous) => ({ ...previous, only: next.length > 0 ? next : undefined }) })
      },
    }
  })

  const openView = (key: ViewKey): void => {
    void navigate({ to: '/mail', search: { account: accountId, view: key } })
  }
  const viewsItems: PaletteItem[] = [
    ...BUILT_IN_VIEWS.map((key): PaletteItem => ({
      id: `view:${key}`,
      group: 'views',
      label: builtInViewName(t, key),
      keywords: t('palette.viewKeywords'),
      run: () => {
        openView(key)
      },
    })),
    ...savedViews.map((saved): PaletteItem => ({
      id: `view:${String(saved.id)}`,
      group: 'views',
      label: saved.name,
      keywords: t('palette.viewKeywords'),
      run: () => {
        openView(saved.id)
      },
    })),
    ...(['snoozed', 'scheduled'] as const).map((list): PaletteItem => ({
      id: `list:${list}`,
      group: 'views',
      label: t(list === 'snoozed' ? 'snooze.list' : 'scheduled.title'),
      run: () => {
        void navigate({ to: '/mail', search: (previous) => ({ ...previous, list }) })
      },
    })),
  ]

  const goToFolders = accounts.flatMap((account) =>
    (loadedFolders(triage.folders[account.id]) ?? [])
      .filter((each) => each.selectable)
      .map(
        (each): PaletteItem => ({
          id: `folder:${String(account.id)}:${each.path}`,
          group: 'folders',
          label: folderName(t, each),
          detail: account.display_name,
          run: () => {
            void navigate({ to: '/mail', search: { account: account.id, folder: each.path } })
          },
        }),
      ),
  )
  const accountItems = accounts.map(
    (account): PaletteItem => ({
      id: `account:${String(account.id)}`,
      group: 'accounts',
      label: account.display_name,
      run: () => {
        void navigate({ to: '/mail', search: { account: account.id } })
      },
    }),
  )

  const signedIn = auth?.status === 'signed-in'
  const { appearance, save } = useAppearance()
  const toast = useToast()
  const chosen = appearance.row_actions
  // No more to show once the rows have as many as they take: hiding one makes room.
  const rowActionItems = (signedIn ? ROW_ACTIONS : [])
    .filter((action) => chosen.includes(action) || chosen.length < MAX_ROW_ACTIONS)
    .map((action): PaletteItem => {
      const included = !chosen.includes(action)
      const name = { action: t(`appearance.rowActionNames.${action}`) }
      return {
        id: `rowAction:${action}`,
        group: 'settings',
        label: included ? t('palette.showRowAction', name) : t('palette.hideRowAction', name),
        run: () => {
          save({ row_actions: withRowAction(chosen, action, included) }).then(
            () => {
              toast.show({ message: included ? t('palette.rowActionShown', name) : t('palette.rowActionHidden', name) })
            },
            (error: unknown) => {
              toast.show({ message: apiErrorMessage(error, t('appearance.saveFailed')), tone: 'error' })
            },
          )
        },
      }
    })

  const splitItems: PaletteItem[] = split.offered
    ? [
        {
          id: 'splitView',
          group: 'settings',
          label: t(split.layout === 'split' ? 'palette.splitOff' : 'palette.splitOn'),
          keywords: t('palette.splitKeywords'),
          run: split.toggle,
        },
      ]
    : []

  usePaletteItems('mail', [
    ...actionItems,
    ...refreshItems,
    ...selectionItems,
    ...folderItems,
    ...viewItems,
    ...quickItems,
    ...viewsItems,
    ...goToFolders,
    ...accountItems,
    ...rowActionItems,
    ...splitItems,
  ])
  return null
}
