import { createElement, useEffect, useRef, useState, type MouseEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { EllipsisVertical, FileUp, ListChecks, Menu as MenuIcon, RefreshCw, Search, X } from 'lucide-react'

import type { Account, AccountId } from '@/api/accounts.ts'
import { isBuiltInView, type ViewKey } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { PaletteButton } from '@/palette/palette-host.tsx'

import { useComposeAction } from './compose-action.ts'
import { useImportDraft } from './import-draft.tsx'
import { MAIL_NS } from './i18n.ts'
import { MailSidebar } from './mail-sidebar.tsx'
import { folderName } from './messages.ts'
import { viewsQuery } from './queries.ts'
import { useRefresh } from './refresh-context.ts'
import { SELECT_MODE_KEY } from './shortcuts.ts'
import { isSameFolder, useAccountFolders, useTriage } from './triage-context.ts'
import { builtInViewName } from './views.ts'

/**
 * The Mail header on a narrow screen (below `lg`, where the folder pane is no column): ☰ opening
 * the folders drawer, the name of what the list shows, a button showing the search form
 * (`searchId`), on a phone one opening the command palette, one starting a message, and a menu of
 * what stood above the list (Select, Refresh, Import), leaving the room to its rows. `hidden` while a message or the composer takes the screen,
 * which closes the drawer too (Edit in its Scheduled list opens the composer, for one). It sticks
 * under the app header, which a phone hides on the mail screen: this one stands in for it there.
 */
export function MailHeader({
  accounts,
  accountId,
  folder,
  view,
  subfolders,
  searching,
  searchId,
  searchShown,
  onSearch,
  hidden,
}: {
  accounts: Account[]
  accountId: AccountId
  /** The folder shown, `null` while a search or a view is. */
  folder: string | null
  view: ViewKey | null
  subfolders: boolean
  /** The list shows a search's results. */
  searching: boolean
  searchId: string
  searchShown: boolean
  onSearch: () => void
  hidden: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [drawer, setDrawer] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  // Closed by the user, the drawer gives the focus back to ☰ once gone: until then the modal keeps
  // the page behind, ☰ included, out of reach of focus.
  const refocus = useRef(false)
  useEffect(() => {
    if (!drawer && refocus.current) {
      refocus.current = false
      menuButton.current?.focus()
    }
  }, [drawer])
  const title = useShownTitle(accountId, folder, view, searching)
  // Left open, the modal drawer would keep the screen that took its place out of reach.
  if (hidden && drawer) {
    setDrawer(false)
  }
  return (
    <>
      <header hidden={hidden} className="sticky top-(--sticky-top) z-20 flex items-center gap-1 border-b bg-background px-2 py-1.5">
      <Button
        ref={menuButton}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('mobile.folders')}
        aria-haspopup="dialog"
        aria-expanded={drawer}
        onClick={() => {
          setDrawer(true)
        }}
      >
        <MenuIcon aria-hidden="true" />
      </Button>
      <h2 className="min-w-0 flex-1 truncate px-1 text-base font-semibold">{title}</h2>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('mobile.search')}
        aria-expanded={searchShown}
        aria-controls={searchId}
        onClick={onSearch}
      >
        <Search aria-hidden="true" />
      </Button>
      {/* From `md` up the app header, shown above, has its own. */}
      <PaletteButton className="md:hidden" />
      <ComposeButton accountId={accountId} />
      <ListMenu accountId={accountId} />
      </header>
      {/* Not within the header, which `hidden` takes off the screen. */}
      {drawer && !hidden && (
        <FolderDrawer
          sidebar={{ accounts, accountId, folder, view, subfolders }}
          onClose={() => {
            refocus.current = true
            setDrawer(false)
          }}
        />
      )}
    </>
  )
}

/** What the list shows, named: the search's results, a view, or the folder. */
function useShownTitle(accountId: AccountId, folder: string | null, view: ViewKey | null, searching: boolean): string {
  const { t } = useTranslation(MAIL_NS)
  const saved = useQuery(viewsQuery()).data
  // Read here too: on a narrow screen the folder pane is mounted only in its drawer.
  const { state } = useAccountFolders(accountId)
  const folders = state.kind === 'loaded' ? state.value : undefined
  if (searching) {
    return t('list.results')
  }
  if (view !== null) {
    return isBuiltInView(view) ? builtInViewName(t, view) : (saved?.find((each) => each.id === view)?.name ?? t('mail.title'))
  }
  if (folder === null) {
    return t('mail.title')
  }
  const found = folders?.find((each) => isSameFolder(each.path, folder))
  return found === undefined ? folder : folderName(t, found)
}

/** The list's own actions, in a menu: Select, Refresh and Import, which takes a built message in as a draft. */
function ListMenu({ accountId }: { accountId: AccountId }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const triage = useTriage()
  const { busy, refresh } = useRefresh()
  const { reason } = useComposeAction(accountId)
  const importing = useImportDraft(accountId)
  const items: MenuItem[] = [
    ...(triage.selectMode
      ? []
      : [{
          label: t('triage.selectMode'),
          icon: <ListChecks aria-hidden="true" />,
          shortcut: SELECT_MODE_KEY,
          onSelect: () => {
            triage.setSelectMode(true)
          },
        }]),
    {
      label: t('refresh.label'),
      icon: <RefreshCw aria-hidden="true" />,
      disabledReason: busy ? t('refresh.busy') : null,
      onSelect: refresh,
    },
    // As Compose, only where the account can save a draft.
    ...(reason === null ? [{ label: t('designed.import'), icon: <FileUp aria-hidden="true" />, onSelect: importing.start }] : []),
  ]
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('mobile.more')}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        // The menu's click-outside does not see this press: a second tap closes the menu.
        onPointerDown={(event) => {
          event.stopPropagation()
        }}
        onClick={(event) => {
          setAnchor(anchor === null ? event.currentTarget : null)
        }}
      >
        <EllipsisVertical aria-hidden="true" />
      </Button>
      {anchor !== null && (
        <Menu
          label={t('mobile.more')}
          anchor={anchor}
          items={items}
          onClose={() => {
            setAnchor(null)
          }}
        />
      )}
      {importing.dialog}
    </>
  )
}

/** Starts a message on the account shown, as `c` does; focus comes back to it once the composer closes. */
function ComposeButton({ accountId }: { accountId: AccountId }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { action, context, reason, run, button } = useComposeAction(accountId)
  const label = t(action.label(context))
  return (
    <Button
      ref={button}
      type="button"
      size="icon"
      aria-label={label}
      title={reason === null ? `${label} (${action.shortcut ?? ''})` : t(reason)}
      aria-keyshortcuts={action.shortcut}
      aria-disabled={reason !== null}
      onClick={run}
    >
      {createElement(action.icon(context), { 'aria-hidden': true })}
    </Button>
  )
}

/**
 * The folder pane in a drawer from the left: a modal dialog, which keeps focus within it and the
 * page behind out of reach. Escape, the scrim, its Close button or a folder or view picked (a link
 * followed) closes it; `onClose` gives the focus back.
 */
function FolderDrawer({
  sidebar,
  onClose,
}: {
  sidebar: { accounts: Account[]; accountId: AccountId; folder: string | null; view: ViewKey | null; subfolders: boolean }
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)

  function onClick(event: MouseEvent<HTMLDialogElement>): void {
    const drawer = event.currentTarget
    // The scrim is the dialog itself, which its content fills.
    if (event.target === drawer) {
      onClose()
      return
    }
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    // A link of the pane, not one in a dialog opened from it.
    if (link !== null && link.closest('dialog') === drawer) {
      onClose()
    }
  }

  return (
    <Dialog
      label={t('mobile.folders')}
      onCancel={onClose}
      onClick={onClick}
      className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-80 max-w-[85vw] rounded-none border-0 border-r p-0 shadow-lg transition-[translate] duration-200 starting:open:-translate-x-full motion-reduce:transition-none"
    >
      <div className="flex h-full flex-col overflow-y-auto pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center gap-1 px-3 pt-2">
          <p className="min-w-0 flex-1 px-2 text-base font-semibold">{t('folders.title')}</p>
          <Button type="button" variant="ghost" size="icon" aria-label={t('mobile.closeFolders')} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
        <MailSidebar {...sidebar} />
      </div>
    </Dialog>
  )
}
