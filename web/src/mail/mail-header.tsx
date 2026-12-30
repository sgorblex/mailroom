import { createElement, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Columns2, EllipsisVertical, FileUp, ListChecks, RefreshCw, Search } from 'lucide-react'

import { AccountName } from '@/accounts/account-name.tsx'
import type { Account, AccountId } from '@/api/accounts.ts'
import type { ViewKey } from '@/api/mail.ts'
import { AppPages } from '@/auth/app-pages.tsx'
import { DrawerButton } from '@/auth/drawer-button.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Drawer } from '@/components/ui/drawer.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { titleWithKey, useKeyName } from '@/lib/single-keys.ts'
import { cn } from '@/lib/utils.ts'
import { PaletteButton } from '@/palette/palette-host.tsx'

import { useComposeAction } from './compose-action.ts'
import { useImportDraft } from './import-draft.tsx'
import { MAIL_NS } from './i18n.ts'
import { useSplitView } from './mail-layout.ts'
import { MailSidebar } from './mail-sidebar.tsx'
import { useRefresh } from './refresh-context.ts'
import { SELECT_MODE_KEY } from './shortcuts.ts'
import { useShownTitle } from './shown-title.ts'
import { useTriage } from './triage-context.ts'

/**
 * The Mail header off the desktop layout (a phone, or the split view, where the folder pane is no
 * column): ☰ opening the folders drawer, the name of what the list shows (a folder's over its
 * account's, for a user of several), a button showing the search form (`searchId`), one opening the
 * command palette, one starting a message, and a menu of what stood above the list (Select, Refresh,
 * Import) and the split view's switch, leaving the room to its rows. `hidden` while a message or the
 * composer takes the screen, which closes the drawer too (Edit in its Scheduled list opens the
 * composer, for one). It sticks to the top of the page, standing in for the app header, which hides
 * while this one is there.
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
  // A view's or a search's rows name their own.
  const owner = folder !== null && accounts.length > 1 ? accounts.find((each) => each.id === accountId) : undefined
  // Left open, the modal drawer would keep the screen that took its place out of reach.
  if (hidden && drawer) {
    setDrawer(false)
  }
  return (
    <>
      <header hidden={hidden} className="sticky top-(--sticky-top) z-20 flex items-center gap-1 border-b bg-background px-2 py-1.5">
      <DrawerButton
        ref={menuButton}
        label={t('mobile.folders')}
        open={drawer}
        onOpen={() => {
          setDrawer(true)
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col px-1">
        <h2 className={cn('truncate text-base font-semibold', owner !== undefined && 'leading-5')}>{title}</h2>
        {owner !== undefined && <AccountName account={owner} className="text-xs text-muted-foreground" />}
      </div>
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
      <PaletteButton />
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

/** The list's own actions, in a menu: Select, Refresh, Import, which takes a built message in as a
 * draft, and Split view. */
function ListMenu({ accountId }: { accountId: AccountId }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const triage = useTriage()
  const { busy, refresh } = useRefresh()
  const { reason } = useComposeAction(accountId)
  const importing = useImportDraft(accountId)
  const { layout, offered, toggle } = useSplitView()
  const keyName = useKeyName()
  const items: MenuItem[] = [
    ...(triage.selectMode
      ? []
      : [{
          label: t('triage.selectMode'),
          icon: <ListChecks aria-hidden="true" />,
          shortcut: keyName(SELECT_MODE_KEY),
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
    ...(offered ? [{ label: t('mobile.split'), icon: <Columns2 aria-hidden="true" />, checked: layout === 'split', onSelect: toggle }] : []),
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
  const key = useKeyName()(action.shortcut)
  return (
    <Button
      ref={button}
      type="button"
      size="icon"
      aria-label={label}
      title={reason === null ? titleWithKey(label, key) : t(reason)}
      aria-keyshortcuts={key}
      aria-disabled={reason !== null}
      onClick={run}
    >
      {createElement(action.icon(context), { 'aria-hidden': true })}
    </Button>
  )
}

/** The folder pane in a drawer, over the app's pages; a folder, a view or a page picked closes it, and `onClose` gives the focus back. */
function FolderDrawer({
  sidebar,
  onClose,
}: {
  sidebar: { accounts: Account[]; accountId: AccountId; folder: string | null; view: ViewKey | null; subfolders: boolean }
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <Drawer label={t('mobile.folders')} title={t('folders.title')} closeLabel={t('mobile.closeFolders')} onClose={onClose}>
      <MailSidebar {...sidebar} />
      <AppPages onSignOut={onClose} />
    </Drawer>
  )
}
