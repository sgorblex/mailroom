import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'

import { AccountsContext } from '@/accounts/accounts-context.ts'
import { keywordsQuery } from '@/accounts/keywords.ts'
import { accountErrorMessage } from '@/accounts/messages.ts'
import { type AccountId, listAccounts, type Account } from '@/api/accounts.ts'
import {
  ALL_INBOXES,
  isBuiltInView,
  isRoleView,
  listMessages,
  searchMessages,
  viewMessages,
  type MailFolder,
  type MatchScope,
  type MessagePage,
  type RefreshScope,
  type SearchQuery,
  type ViewKey,
} from '@/api/mail.ts'
import { countLeftOut, type Place, type QuickView } from '@/api/quick-views.ts'
import { useConversations, useInboxSubfolders } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { readDevicePref, writeDevicePref } from '@/lib/device-prefs.ts'
import { focusLost } from '@/lib/keep-focus.ts'
import { usePageTitle } from '@/lib/page-title.ts'
import { cn } from '@/lib/utils.ts'

import { AccountOnScreen } from './account-on-screen.ts'
import { ComposeBar } from './compose-bar.tsx'
import { useCompose } from './compose-context.ts'
import { ComposeProvider } from './compose-provider.tsx'
import { Composer } from './composer.tsx'
import { useFolderPane } from './folder-pane.ts'
import { FolderPane } from './folder-pane-view.tsx'
import { findNode, folderTree, hasListedSubfolders } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { indexScope, scopeReads } from './index-progress.ts'
import { IndexingNotice } from './indexing-notice.tsx'
import { useLiveEvents, useLiveStatus, useLiveViewedFolders, useLiveViewing, VIEWED_FOLDERS } from './live-context.ts'
import { refreshLive } from './live-refresh.ts'
import { ListPane } from './list-pane.tsx'
import { MailHeader } from './mail-header.tsx'
import { MessageList } from './message-list.tsx'
import { useReadingPane } from './reading-pane.ts'
import { ReadingBack } from './reading-back.ts'
import { ReadingView } from './reading-view.tsx'
import { SearchForm } from './search-form.tsx'
import { useSearchScope, viewScope } from './search-scope.ts'
import { BulkHost } from './select-matching.tsx'
import { NewSenderHost } from './new-sender-dialog.tsx'
import { ScheduledList } from './scheduled-sends.tsx'
import { ShortcutSheet, ShortcutSheetButton } from './shortcut-sheet.tsx'
import { useShownTitle } from './shown-title.ts'
import { SnoozedList } from './snoozed-list.tsx'
import { ComposeAnnouncer } from './send-status.tsx'
import { HeldToasts } from './held-toasts.tsx'
import { useMailShortcuts } from './shortcuts.ts'
import { MailPaletteHost } from './palette-items.tsx'
import { InboxSubfoldersButton } from './inbox-subfolders.tsx'
import { storedSubfolders } from './subfolder-view.ts'
import { MuteProvider } from './mute-provider.tsx'
import { SnoozeProvider } from './snooze-provider.tsx'
import { TagProvider } from './tag-provider.tsx'
import { RefreshButton } from './refresh-button.tsx'
import { useRefresh } from './refresh-context.ts'
import { RefreshProvider } from './refresh-provider.tsx'
import { ACCOUNTS_KEY, messagesKey, quickViewsQuery, readListAhead, viewsQuery } from './queries.ts'
import { SuggestionOffer } from './suggestion-offer.tsx'
import { ToastHost } from './toast.tsx'
import { SpamFilterOffer } from './spam-filter-offer.tsx'
import { OutcomeAnnouncer, Toolbar } from './toolbar.tsx'
import { QuickFilters } from './quick-filters.tsx'
import { QuickViewsBar, QuickViewsFailed, QuickViewStatus } from './quick-views-bar.tsx'
import { quickPlace, quickSource, shownQuickView } from './quick-views.ts'
import { listQuery, shownView, type MailSearch, type QuickFilter } from './route-search.ts'
import { IndexOffer, NoFoldersNotice, NotIndexedNotice } from './saved-views.tsx'
import { asksText, groupsOf } from './search-syntax.ts'
import { isSameFolder, loadedFolders, roleFolder, useTriage } from './triage-context.ts'
import { TriageProvider } from './triage-provider.tsx'
import { viewFolder, viewInterest, viewOf, viewScopes, viewSource, type ShownView } from './views.ts'

const DEFAULT_FOLDER = 'INBOX'
/** The account last shown on this device, whose folders `/mail` without one shows. */
const ACCOUNT_PREF = 'mail.account'
const isAccountId = (value: unknown): value is AccountId | null => value === null || Number.isInteger(value)
const LIST_PANE_ID = 'mail-list'

/**
 * The mail client: accounts and folders, the message list (a folder or a search) and the open
 * message — laid out as `MailLayout` says: three panes on the desktop (the message right of the list,
 * below it, or over it, as the user chose), the message beside the list in the split view, or one
 * after the other, as on a phone, where an open message takes the screen.
 */
export function MailScreen(): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const search = useSearch({ from: '/mail', select: screenSearch, structuralSharing: true })
  const navigate = useNavigate()
  // Kept between visits, so coming back shows the screen at once; read again behind it, as the
  // Accounts page changes them without this cache.
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), refetchOnMount: 'always' })
  // Asked of the servers apart from the accounts, which never wait on a mailbox login: Handled is
  // offered as not known until the answer comes.
  useQuery({ ...keywordsQuery(), refetchOnMount: 'always' })
  const [sheet, setSheet] = useState(false)
  const savedViews = useQuery(viewsQuery()).data
  // Asked beside the accounts: a list, and its reading ahead, wait for them, to read with its
  // default or not.
  const quickViews = useQuery(quickViewsQuery()).data
  const grouped = useConversations()
  // Read once: another tab switching account must not change the one this tab shows.
  const [remembered] = useState(() => readDevicePref<AccountId | null>(ACCOUNT_PREF, null, isAccountId))
  const { included } = useInboxSubfolders()
  const viewed = useViewSubfolders(search.view)
  useListAhead(accounts.status === 'pending', search, remembered, grouped, included, quickViews)
  const routed = search.account
  const known = accounts.data?.some((account) => account.id === routed) === true
  // The account the route shows, kept for the next `/mail` without one. Written when the route
  // changes only, never in answer to another tab's write, so two tabs on two accounts settle.
  useEffect(() => {
    if (known && routed !== undefined) {
      writeDevicePref(ACCOUNT_PREF, routed)
    }
  }, [known, routed])
  const accountIds = useMemo(() => accounts.data?.map((account) => account.id) ?? [], [accounts.data])
  const openSheet = useCallback(() => {
    setSheet(true)
  }, [])

  // With an account, the panes name what they show.
  usePageTitle(accounts.data?.[0] === undefined ? t('mail.title') : null)

  if (accounts.status === 'pending') {
    return (
      <main className="flex-1 p-6">
        <h1 className="sr-only">{t('mail.title')}</h1>
        <p role="status" className="text-muted-foreground">
          {t('accounts.loading')}
        </p>
      </main>
    )
  }
  if (accounts.status === 'error') {
    return (
      <main className="flex flex-1 flex-col items-start gap-3 p-6">
        <h1 className="sr-only">{t('mail.title')}</h1>
        <p role="alert">{accountErrorMessage(t, accounts.error, t('accounts.loadFailed'))}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void accounts.refetch()
          }}
        >
          {t('auth.retry')}
        </Button>
      </main>
    )
  }
  const first = accounts.data[0]
  if (first === undefined) {
    return (
      <main className="flex-1 p-6">
        <h1 className="sr-only">{t('mail.title')}</h1>
        <p className="text-muted-foreground">
          {t('mail.noAccounts')}{' '}
          <Link to="/settings/accounts" className="text-foreground underline underline-offset-4">
            {t('mail.goToAccounts')}
          </Link>
        </p>
      </main>
    )
  }

  const accountId =
    search.account ?? accounts.data.find((account) => account.id === remembered)?.id ?? first.id
  const folder = search.folder ?? DEFAULT_FOLDER
  const requested = search.sub ?? storedSubfolders(accountId, folder)
  const listed = listQuery(accountId, folder, search.q, search.only)
  const view = shownView(search)
  const quickView = shownQuickView(quickViews, quickPlace(accountId, folder, listed, view), search.quick)
  const viewOfKey = (key: ViewKey): ShownView | undefined => viewOf(key, savedViews)
  const closeList = (): void => {
    void navigate({ to: '/mail', search: (previous) => ({ ...previous, list: undefined }), replace: true })
  }
  return (
    <AccountsContext value={accounts.data}>
      <ToastHost>
        <MuteProvider>
          <TagProvider>
            <TriageProvider
              sourceKey={grouping(
                quickSource(
                  view === undefined ? sourceKey(accountId, folder, requested, listed, included, viewed) : viewSource(view, included, search.only),
                  quickView,
                ),
                grouped,
              )}
              sourceFolder={
                view !== undefined
                  ? viewFolder(viewOfKey(view), included)
                  : listed?.view !== undefined
                    ? viewFolder(viewOfKey(listed.view), included)
                    : shownFolder(folder, listed)
              }
              accounts={accountIds}
            >
              <SnoozeProvider>
                <ComposeProvider accounts={accounts.data} accountId={accountId}>
                  <ListRefresh accountId={accountId} folder={folder} requested={requested}>
                    <HeldToasts />
                    <SuggestionOffer />
                    <MailShortcuts accountId={accountId} onHelp={openSheet} />
                    <MailPanes
                      accounts={accounts.data}
                      accountId={accountId}
                      folder={folder}
                      requested={requested}
                      onHelp={openSheet}
                    />
                    {sheet && (
                      <ShortcutSheet
                        onClose={() => {
                          setSheet(false)
                        }}
                      />
                    )}
                    {search.list === 'snoozed' && <SnoozedList onClose={closeList} />}
                    {search.list === 'scheduled' && <ScheduledList onClose={closeList} />}
                  </ListRefresh>
                </ComposeProvider>
              </SnoozeProvider>
            </TriageProvider>
          </TagProvider>
        </MuteProvider>
      </ToastHost>
    </AccountsContext>
  )
}

/** Refreshes the list the route shows: its folder or search, by conversation as it is read, or its view. */
function ListRefresh({
  accountId,
  folder,
  requested,
  children,
}: {
  accountId: AccountId
  folder: string
  /** As `MailPanes`'s. */
  requested: boolean
  children: ReactNode
}): ReactElement {
  const search = useSearch({ from: '/mail', select: refreshSearch, structuralSharing: true })
  const subfolders = useListedSubfolders(accountId, folder, requested)
  const grouped = useConversations()
  const { included } = useInboxSubfolders()
  const view = shownView(search)
  const viewed = useViewSubfolders(search.view)
  const listed = listQuery(accountId, folder, search.q, search.only)
  const quickView = shownQuickView(useQuery(quickViewsQuery()).data, quickPlace(accountId, folder, listed, view), search.quick)
  if (view !== undefined) {
    return (
      <RefreshProvider scope={viewRefresh(view, included)} source={grouping(quickSource(viewSource(view, included, search.only), quickView), grouped)}>
        {children}
      </RefreshProvider>
    )
  }
  const scope =
    listed === undefined
      ? { account: String(accountId), folder, subfolders }
      : listed.view !== undefined
        ? viewRefresh(listed.view, included)
        : listed.sources !== undefined
          ? { sources: listed.sources }
          : {
            account: listed.account,
            folder: listed.folder,
            subfolders: searchesSubfolders(accountId, folder, subfolders, listed, included, viewed),
          }
  return (
    <RefreshProvider scope={scope} source={grouping(quickSource(sourceKey(accountId, folder, subfolders, listed, included, viewed), quickView), grouped)}>
      {children}
    </RefreshProvider>
  )
}

/**
 * The three panes. The reading pane sits where the user put it, right of the list or below it; or,
 * set off, an open message or the composer takes the list's place with Back (the message with the
 * toolbar acting on the selection), the list scrolled where it was underneath. Off the desktop
 * layout a header with the folders drawer, search and compose tops the list, which takes the
 * width, and an open message or composer takes the screen; or, in the split view, the message or
 * the composer shows beside the list, under the same header.
 */
function MailPanes({
  accounts,
  accountId,
  folder,
  requested,
  onHelp,
}: {
  accounts: Account[]
  accountId: AccountId
  folder: string
  /** The folder is to be listed with its subfolders (the URL's `sub`, else this browser's choice). */
  requested: boolean
  /** Opens the shortcut sheet. */
  onHelp: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const search = useSearch({ from: '/mail', select: panesSearch, structuralSharing: true })
  const subfolders = useListedSubfolders(accountId, folder, requested)
  const { session, shown } = useCompose()
  const { position, layout, fullView } = useReadingPane()
  const wide = layout === 'desktop'
  const split = layout === 'split'
  const open = search.message
  const covered = open !== undefined || shown
  // On a phone's screen the message or the composer has it all: the list and the header are hidden.
  const taken = covered && layout === 'single'
  const overlaid = wide && position === 'off' && covered
  // The list's toolbar on one row: above a reading pane below it.
  const compact = wide && position === 'below'
  // A search or a view holds no folder's viewing interest.
  const showsFolder = search.q === undefined && search.view === undefined
  const view = shownView(search)
  const scope = useSearchScope(accounts, accountId, folder, subfolders, search.view)
  useLiveViewing(showsFolder ? { account: accountId, folder } : null)
  const readingPane = useRef<HTMLElement>(null)
  useFocusClosedRow(overlaid, search.thread ?? open)
  const searchId = useId()
  const [searchOpen, setSearchOpen] = useState(false)
  // Off the desktop layout the search form shows on request, and while a search is shown.
  const searchShown = wide || searchOpen || search.q !== undefined
  const shownFolder = showsFolder ? folder : null
  const { collapsed } = useFolderPane()
  // Named by the folder pane, by the header, or by the search's scope above the list.
  const accountOnScreen = showsFolder && !taken && !(overlaid && collapsed) ? accountId : null
  const shownTitle = useShownTitle(accountId, shownFolder, view ?? null, search.q !== undefined)
  const owner = shownFolder !== null && accounts.length > 1 ? accounts.find((each) => each.id === accountId)?.display_name : undefined
  usePageTitle(shownTitle, ...(owner === undefined ? [] : [owner]))
  // Opened from the header: typed into once shown.
  const focusSearch = useRef(false)
  const focusSearchField = useCallback(() => {
    document.getElementById(searchId)?.querySelector<HTMLInputElement>('input')?.focus()
  }, [searchId])
  useEffect(() => {
    if (searchShown && focusSearch.current) {
      focusSearch.current = false
      focusSearchField()
    }
  }, [searchShown, focusSearchField])
  return (
    // On the desktop layout it takes the window's height left under the header and no more, each pane
    // scrolling on its own: a flex basis of 0 px, not flex-1's 0 %, which a column only as high as
    // its content (min-h-dvh) reads as the content's height, letting the whole page scroll.
    // So does the single layout's list, its rows the one thing scrolling under the header; an open
    // message there scrolls with the page, as one. The split view's two panes scroll on their own.
    <main
      data-mail-layout={layout}
      // No suggestion card shows over a message or a draft (`AppCard`).
      data-mail-open={covered ? '' : undefined}
      className={cn('flex flex-1 flex-col desktop:min-h-0 desktop:basis-0 desktop:flex-row desktop:border-t', !taken && 'min-h-0 basis-0')}
    >
      <h1 className="sr-only">{t('mail.title')}</h1>
      {wide ? (
        <FolderPane
          accounts={accounts}
          accountId={accountId}
          folder={shownFolder}
          view={view ?? null}
          subfolders={subfolders}
        />
      ) : (
        <MailHeader
          accounts={accounts}
          accountId={accountId}
          folder={shownFolder}
          view={view ?? null}
          subfolders={subfolders}
          searching={search.q !== undefined}
          searchId={searchId}
          searchShown={searchShown}
          onSearch={() => {
            // A search shown keeps its form: the button takes the cursor there.
            if (search.q !== undefined) {
              focusSearchField()
              return
            }
            focusSearch.current = !searchShown
            setSearchOpen(!searchShown)
          }}
          hidden={taken}
        />
      )}
      <div className={cn('relative flex min-w-0 flex-1 flex-col desktop:min-h-0', position !== 'below' && 'desktop:flex-row split:flex-row', !taken && 'min-h-0')}>
        {/* On a phone the open message hides the list, but not the toolbar acting on the selection. */}
        <ListPane
          id={LIST_PANE_ID}
          label={t('list.label')}
          pane={readingPane}
          position={position}
          overlaid={overlaid}
          // Off the desktop layout the rows take the whole width: what stands above them has its own margins.
          className={cn(
            'min-w-0 flex-col desktop:flex desktop:gap-3 desktop:overflow-y-auto desktop:p-3',
            shown && !split ? 'hidden' : 'flex',
            !taken && 'not-desktop:min-h-0 not-desktop:flex-1',
          )}
        >
          {/* With the reading pane below, its height is short: Compose, the search and the shortcut
              sheet share one row. */}
          {wide ? (
            <div className={cn('flex gap-3', compact ? 'items-start' : 'flex-col')}>
              <div className={cn('flex items-start gap-2', compact ? 'max-w-sm shrink-0' : 'min-w-0')}>
                <div className="min-w-0 flex-1">
                  <ComposeBar accountId={accountId} />
                </div>
                {!compact && <ShortcutSheetButton onClick={onHelp} />}
              </div>
              <div
                id={searchId}
                className={cn(
                  'flex flex-col gap-3',
                  compact && 'min-w-0 flex-1',
                  !searchShown && 'hidden',
                )}
              >
                <SearchForm
                  key={JSON.stringify([search.q ?? null, scope?.line ?? null])}
                  accounts={accounts}
                  accountId={accountId}
                  folder={folder}
                  scope={scope}
                  query={search.q}
                  only={search.only}
                  compact={compact}
                />
              </div>
              {compact && <ShortcutSheetButton onClick={onHelp} />}
            </div>
          ) : (
            <>
              {/* The header has Compose, and its menu Import: here only Back to the draft and the sent
                  notices, which stay above a message taking the screen. */}
              <ComposeBar accountId={accountId} starts="none" className="px-3 pt-2 empty:hidden" />
              <div id={searchId} className={cn('px-3 pt-2', (taken || !searchShown) && 'hidden')}>
                <SearchForm
                  key={JSON.stringify([search.q ?? null, scope?.line ?? null])}
                  accounts={accounts}
                  accountId={accountId}
                  folder={folder}
                  scope={scope}
                  query={search.q}
                  only={search.only}
                  compact={false}
                />
              </div>
            </>
          )}
          {/* Over the list, the message carries the toolbar acting on the selection. */}
          {!overlaid && <Toolbar className="not-desktop:px-3 not-desktop:pt-2" />}
          <div className="not-desktop:px-3 not-desktop:pt-2 empty:hidden">
            <SpamFilterOffer />
          </div>
          {/* Takes what height the pane has left, the list scrolling within it. */}
          <div
            className={cn(
              'flex flex-col gap-2 not-desktop:min-h-0 not-desktop:flex-1 not-desktop:px-3 not-desktop:pt-2 desktop:flex-1 desktop:gap-3',
              position === 'below' ? 'desktop:min-h-32' : 'desktop:min-h-64',
              taken && 'hidden',
            )}
          >
            {view === undefined ? (
              <Listing accounts={accounts} accountId={accountId} folder={folder} subfolders={subfolders} />
            ) : (
              <ViewListing key={view} accounts={accounts} view={view} />
            )}
          </div>
        </ListPane>
        {/* In the split view the message's action bar, fixed, is at the foot of this box (`contain`
            makes it what fixed things hang on), which reaches the screen's edge. */}
        <div className="contents split:flex split:min-h-0 split:min-w-0 split:flex-1 split:contain-layout">
          <section
            ref={readingPane}
            aria-label={t('message.label')}
            data-skip-part={covered ? '' : undefined}
            className={cn(
              'min-w-0 flex-1 flex-col px-3 pt-2 desktop:min-h-0 desktop:overflow-y-auto desktop:p-3',
              covered || split ? 'flex' : 'hidden',
              'split:min-h-0 split:scroll-pb-(--action-bar) split:overflow-y-auto',
              // Room for the message's action bar, fixed at its foot, or for the home indicator alone.
              !wide && 'pb-[calc(max(env(safe-area-inset-bottom),var(--action-bar,0px))+1rem)]',
              position === 'off' ? 'desktop:absolute desktop:inset-0 desktop:bg-background' : 'desktop:flex',
              position === 'off' && !covered && 'desktop:hidden',
            )}
          >
            {overlaid && !shown && <Toolbar className="mb-4" />}
            {/* Stays mounted behind an open message: what is being written lives in it. */}
            {session !== null && (
              <div hidden={!shown} className={shown ? 'flex flex-1 flex-col' : undefined}>
                <Composer key={session.id} session={session} />
              </div>
            )}
            {!shown &&
              (open === undefined ? (
                <p className="m-auto text-sm text-muted-foreground">{t('message.none')}</p>
              ) : (
                <ReadingBack value={fullView ? <BackToList /> : null}>
                  <AccountOnScreen value={accountOnScreen}>
                    <ReadingView message={open} thread={search.thread} />
                  </AccountOnScreen>
                </ReadingBack>
              ))}
          </section>
        </div>
      </div>
      <OutcomeAnnouncer />
      <ComposeAnnouncer />
      <BulkHost />
      <NewSenderHost />
      <MailPaletteHost accounts={accounts} accountId={accountId} folder={shownFolder} subfolders={subfolders} view={view ?? null} />
    </main>
  )
}

/** Back to the list, an icon beside the subject of a message that took its place. */
function BackToList(): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <Link
      to="/mail"
      search={(previous) => ({ ...previous, message: undefined, thread: undefined })}
      aria-label={t('message.back')}
      title={t('message.back')}
      className="-ml-1.5 grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-10 pointer-coarse:-my-1"
    >
      <ArrowLeft aria-hidden="true" className="size-5" />
    </Link>
  )
}

/**
 * Once the message open over the list (`overlaid`) closes, focus goes back to its row, where the
 * reader left the list, rather than to the page; so it does beside the list when the keyboard's
 * focus went with the message. With the row gone too (archived), to the one after it, else before.
 */
function useFocusClosedRow(overlaid: boolean, shown: string | undefined): void {
  const last = useRef<string | undefined>(undefined)
  const wasOverlaid = useRef(false)
  const around = useRef<(string | undefined)[]>([])
  useEffect(() => {
    const closed = (wasOverlaid.current && !overlaid) || focusLost() ? last.current : undefined
    wasOverlaid.current = overlaid
    last.current = shown
    const listed = (): HTMLElement[] => [...(document.getElementById(LIST_PANE_ID)?.querySelectorAll<HTMLElement>('[data-ref]') ?? [])]
    if (shown === undefined) {
      if (closed !== undefined) {
        const rows = listed()
        const back = [closed, ...around.current].flatMap((ref) => rows.find((row) => ref !== undefined && row.dataset['ref'] === ref) ?? [])
        ;(back[0] ?? rows[0])?.focus()
      }
      return
    }
    around.current = []
    // Read again as focus moves: a message opened by its address comes before the list.
    const look = (): void => {
      const rows = listed()
      const at = rows.findIndex((row) => row.dataset['ref'] === shown)
      if (at !== -1) {
        around.current = [rows[at + 1]?.dataset['ref'], rows[at - 1]?.dataset['ref']]
      }
    }
    look()
    document.addEventListener('focusin', look)
    return () => {
      document.removeEventListener('focusin', look)
    }
  }, [overlaid, shown])
}

/**
 * What each part reads of the URL, a selection: opening a message draws again the panes, which
 * show it, not the whole screen, and the list's own source not at all.
 */
function screenSearch({ account, folder, sub, q, only, quick, view, list }: MailSearch): ScreenSearch {
  return { account, folder, sub, q, only, quick, view, list }
}
type ScreenSearch = Pick<MailSearch, 'account' | 'folder' | 'sub' | 'q' | 'only' | 'quick' | 'view' | 'list'>

function panesSearch({ message, thread, q, only, view }: MailSearch): PanesSearch {
  return { message, thread, q, only, view }
}
type PanesSearch = Pick<MailSearch, 'message' | 'thread' | 'q' | 'only' | 'view'>

function refreshSearch({ view, q, only, quick }: MailSearch): ListingSearch {
  return { view, q, only, quick }
}

function listingSearch({ view, q, only, quick }: MailSearch): ListingSearch {
  return { view, q, only, quick }
}
type ListingSearch = Pick<MailSearch, 'view' | 'q' | 'only' | 'quick'>

function MailShortcuts({ accountId, onHelp }: { accountId: AccountId; onHelp: () => void }): null {
  const { refresh } = useRefresh()
  useMailShortcuts(accountId, onHelp, refresh)
  return null
}

/**
 * Whether the folder is listed with its subfolders: as `requested`, while the account's folders
 * load; then only if it still has subfolders the list can read, so a choice the tree no longer
 * offers to undo (the subfolders gone, or too many) does not hold.
 */
function useListedSubfolders(accountId: AccountId, folder: string, requested: boolean): boolean {
  const folders = loadedFolders(useTriage().folders[accountId])
  return useMemo(() => {
    if (!requested || folders === undefined) {
      return requested
    }
    const node = findNode(folderTree(folders), folder)
    return node !== undefined && hasListedSubfolders(node)
  }, [requested, folders, folder])
}

/**
 * Whether the search reads the folder shown with its subfolders: when they are listed with it and
 * the search is in that folder of that account; or, in *All inboxes*, when it takes in INBOX's (`included`).
 */
function searchesSubfolders(
  accountId: AccountId,
  folder: string,
  subfolders: boolean,
  q: SearchQuery,
  included: boolean,
  viewed: SearchedFolder | null = null,
): boolean {
  if (q.view !== undefined) {
    return q.view === ALL_INBOXES && included
  }
  if (q.sources !== undefined) {
    return false
  }
  if (viewed !== null && q.account === viewed.account && isSameFolder(q.folder ?? DEFAULT_FOLDER, viewed.folder)) {
    return true
  }
  return subfolders && q.account === String(accountId) && q.folder !== undefined && isSameFolder(q.folder, folder)
}

/** An account (its id) and a folder a search reads. */
interface SearchedFolder {
  account: string
  folder: string
}

/**
 * The account and folder of the saved view open (`view`) that is a search kept with its folder's
 * subfolders, which a search there still reads with them; `null` for any other view, or none.
 */
function useViewSubfolders(view: ViewKey | undefined): SearchedFolder | null {
  const saved = useQuery(viewsQuery()).data
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), enabled: false }).data
  const found = view === undefined ? undefined : saved?.find((each) => each.id === view && each.query !== null && each.subfolders)
  if (found === undefined) {
    return null
  }
  const scope = viewScope(found, accounts ?? [])
  return scope.subfolders ? { account: scope.account, folder: scope.folder } : null
}

/** The folder the list shows: the one open, or the search's (INBOX by default); `undefined` over every folder. */
function shownFolder(folder: string, q: SearchQuery | undefined): string | undefined {
  if (q?.sources !== undefined) {
    return undefined
  }
  const shown = q === undefined ? folder : (q.folder ?? DEFAULT_FOLDER)
  return shown === '*' ? undefined : shown
}

/**
 * Reads a page of the folder's messages, or the search's when there is one (`merged`: with the
 * subfolders; `quickView`: with the quick view of that id).
 */
function pageReader(
  accountId: AccountId,
  folder: string,
  merged: boolean,
  query: SearchQuery | null,
  grouped: boolean,
  quickView: number | null,
): (cursor: string | null, signal: AbortSignal) => Promise<MessagePage> {
  return (cursor, signal) =>
    query === null
      ? listMessages(accountId, { folder, subfolders: merged, cursor, grouped, quickView }, signal)
      : searchMessages(query, { subfolders: merged, cursor, grouped, quickView }, signal)
}

/**
 * The list the screen will most likely show once the accounts are in: the view, or the routed
 * account's list, else the one last shown on this device; `null` when no account is known.
 */
function listAhead(
  search: ScreenSearch,
  remembered: AccountId | null,
  grouped: boolean,
  included: boolean,
  quickViews: readonly QuickView[] | undefined,
): { source: string; read: (signal: AbortSignal) => Promise<unknown> } | null {
  const view = shownView(search)
  if (view !== undefined) {
    const only = search.only ?? []
    const quickView = shownQuickView(quickViews, { view }, search.quick)
    return {
      source: grouping(quickSource(viewSource(view, included, only), quickView), grouped),
      read: (signal) => viewMessages(view, null, signal, viewOptions(view, grouped, included, only, quickView?.id ?? null)),
    }
  }
  const accountId = search.account ?? remembered
  if (accountId === null) {
    return null
  }
  const folder = search.folder ?? DEFAULT_FOLDER
  // The folder's subfolders as asked: the list reads them so until the folders are in.
  const requested = search.sub ?? storedSubfolders(accountId, folder)
  const listed = listQuery(accountId, folder, search.q, search.only)
  const merged = listed === undefined ? requested : searchesSubfolders(accountId, folder, requested, listed, included)
  const quickView = shownQuickView(quickViews, quickPlace(accountId, folder, listed, undefined), search.quick)
  const read = pageReader(accountId, folder, merged, listed ?? null, grouped, quickView?.id ?? null)
  // Read ahead without the saved views: a search kept with its subfolders is read again once open.
  return {
    source: grouping(quickSource(sourceKey(accountId, folder, requested, listed, included, null), quickView), grouped),
    read: (signal) => read(null, signal),
  }
}

/**
 * While the accounts load, starts reading the first page of the list most likely shown
 * (`listAhead`), so the list does not wait for the accounts to ask for it, once the
 * `quickViews` are known: read with the list's own, as the list reads it, never twice. A guess the
 * accounts prove wrong (an account removed) is never shown; none is read when they come first.
 */
function useListAhead(
  pending: boolean,
  search: ScreenSearch,
  remembered: AccountId | null,
  grouped: boolean,
  included: boolean,
  quickViews: readonly QuickView[] | undefined,
): void {
  const queryClient = useQueryClient()
  const started = useRef(false)
  useEffect(() => {
    if (!pending || started.current || quickViews === undefined) {
      return
    }
    started.current = true
    const ahead = listAhead(search, remembered, grouped, included, quickViews)
    if (ahead !== null) {
      void readListAhead(queryClient, ahead.source, ahead.read)
    }
  }, [pending, search, remembered, grouped, included, quickViews, queryClient])
}

/** What a refresh of `view`'s list syncs; `included`, *All inboxes* with INBOX's subfolders. */
function viewRefresh(view: ViewKey, included: boolean): RefreshScope {
  return view === ALL_INBOXES && included ? { view, subfolders: true } : { view }
}

/** How `view`'s list is read; `included` as `viewRefresh`'s; `only`, the quick filters on; `quickView`, the quick view on. */
function viewOptions(
  view: ViewKey,
  grouped: boolean,
  included: boolean,
  only: readonly QuickFilter[],
  quickView: number | null,
): { grouped: boolean; subfolders: boolean; only: readonly QuickFilter[]; quickView: number | null } {
  return { grouped, subfolders: view === ALL_INBOXES && included, only, quickView }
}

/** Names the list shown: a folder, or a search (`q` is a new object on every navigation). */
function sourceKey(
  accountId: AccountId,
  folder: string,
  subfolders: boolean,
  q: SearchQuery | undefined,
  included: boolean,
  viewed: SearchedFolder | null,
): string {
  if (q === undefined) {
    return `folder:${String(accountId)}:${subfolders ? '1' : '0'}:${folder}`
  }
  return `search:${searchesSubfolders(accountId, folder, subfolders, q, included, viewed) ? '1' : '0'}:${JSON.stringify(q)}`
}

/** The list `source` names, by conversation when `grouped`: its pages are not the same. */
function grouping(source: string, grouped: boolean): string {
  return grouped ? `${source}:thread` : source
}

/**
 * The folder's messages, or the search's when there is one, narrowed by the quick filters and
 * read with the quick view on (a line above it says what that hides), by conversation when the user groups them; a new source starts over.
 */
const Listing = memo(function Listing({
  accounts,
  accountId,
  folder,
  subfolders,
}: {
  accounts: Account[]
  accountId: AccountId
  folder: string
  subfolders: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { view, q, only, quick } = useSearch({ from: '/mail', select: listingSearch, structuralSharing: true })
  const listed = listQuery(accountId, folder, q, only)
  const grouped = useConversations()
  const { included } = useInboxSubfolders()
  const viewed = useViewSubfolders(view)
  const quickViews = useQuery(quickViewsQuery())
  const place = quickPlace(accountId, folder, listed, undefined)
  const quickView = shownQuickView(quickViews.data, place, quick)
  const quickId = quickView?.id ?? null
  const quickLine = quickView?.query ?? null
  const narrowed = quickLine !== null
  const key = grouping(quickSource(sourceKey(accountId, folder, subfolders, listed, included, viewed), quickView), grouped)
  const searchKey = listed === undefined ? null : JSON.stringify(listed)
  const query = useMemo(() => (searchKey === null ? null : (JSON.parse(searchKey) as SearchQuery)), [searchKey])
  const merged = query === null ? subfolders : searchesSubfolders(accountId, folder, subfolders, query, included, viewed)
  const loadPage = useMemo(
    () => pageReader(accountId, folder, merged, query, grouped, quickId),
    // Its filter or order changed, the quick view reads another list (its source, `key`).
    [accountId, folder, query, merged, grouped, quickId],
  )
  // What "select all matching" acts on: the search, or the folder as a search with no criteria,
  // under the filter of the quick view the list is read with. A search in a view of folders is none: as in
  // the view, only loaded rows are acted on.
  const searchedView = query?.view
  const match = useMemo<MatchScope | undefined>(
    () => (query?.view === undefined ? { query: query ?? { account: String(accountId), folder }, subfolders: merged, quickView: quickId === null ? null : { id: quickId, query: quickLine } } : undefined),
    [accountId, folder, query, merged, quickId, quickLine],
  )
  // What the composer does changes these two folders' lists under the user's eyes.
  const { revision } = useCompose()
  const { folders } = useTriage()
  const accountFolders = loadedFolders(folders[accountId])
  const shownFolder = accountFolders?.find((each) => isSameFolder(each.path, folder))
  const delimiter = (shownFolder ?? accountFolders?.[0])?.delimiter ?? null
  const accountIds = useMemo(() => accounts.map((account) => account.id), [accounts])
  const scope = useMemo(
    () => (query?.view === undefined ? indexScope(accountIds, accountId, folder, merged, delimiter, query) : null),
    [accountIds, accountId, folder, merged, delimiter, query],
  )
  const saved = useQuery(viewsQuery()).data
  const scopes = useMemo(() => {
    const inView = searchedView === undefined ? undefined : viewOf(searchedView, saved)
    if (inView === undefined) {
      // Folders picked one by one: each its own scope, unless the index never answers the search.
      if (query?.sources !== undefined) {
        return query.text === undefined && query.gmail_query === undefined && !asksText(groupsOf(query.query) ?? undefined)
          ? query.sources.map((each) => ({ accounts: [each.account_id], folder: each.folder, subfolders: false, delimiter: null }))
          : []
      }
      return scope === null ? [] : [scope]
    }
    const lists = (id: AccountId): MailFolder[] | undefined => loadedFolders(folders[id])
    return query?.text === undefined && query?.gmail_query === undefined ? viewScopes(inView, accounts, included ? lists : null, lists) : []
  }, [scope, searchedView, saved, query, accounts, included, folders])
  const live = q === undefined && (shownFolder?.role === 'drafts' || shownFolder?.role === 'sent')
  const queryClient = useQueryClient()
  const readRevision = useRef(revision)
  useEffect(() => {
    if (readRevision.current !== revision) {
      readRevision.current = revision
      if (live) {
        void queryClient.invalidateQueries({ queryKey: messagesKey(key, null) })
      }
    }
  }, [revision, live, key, queryClient])
  // A change to a folder the list reads reads its first page again; a search the index never
  // answers (a body's text) is not run again by itself.
  useLiveEvents((event) => {
    if (event.type === 'sync' || event.type === 'suggestion') {
      return
    }
    const allMail = roleFolder(loadedFolders(folders[event.account]), 'all')
    const isAllMail = allMail !== undefined && isSameFolder(allMail.path, event.folder)
    if (scopes.some((each) => scopeReads(each, event.account, event.folder, isAllMail))) {
      refreshLive(queryClient, messagesKey(key, null))
    }
  })
  return (
    <>
      <ListBar place={place} quickView={quickView} only={only} />
      {quickView !== null && (
        <QuickViewStatus
          quickView={quickView}
          source={key}
          loadPage={loadPage}
          // How many of the folder's messages it leaves out; a search's are not counted.
          count={
            q === undefined
              ? (signal) => countLeftOut({ account: accountId, folder }, quickView.id, { subfolders: merged, grouped }, signal)
              : null
          }
        />
      )}
      <LiveNotice />
      {scope !== null && <IndexingNotice scope={scope} />}
      {quickViews.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('list.loading')}
        </p>
      ) : (
        <MessageList
          key={key}
          source={key}
          loadPage={loadPage}
          match={match}
          searching={q !== undefined}
          filtered={only !== undefined || narrowed}
          holdRows={narrowed}
          subfolders={merged}
          hidden={quickView?.hidden}
        />
      )}
    </>
  )
})

/**
 * A view's messages, read from the index (a view by role reads its folders off it live): its
 * folders left out are named above the list, and above *All junk* and *All trash* those read live
 * come with an offer to index them. A change to one of its folders reads its first page again, as
 * does one of them getting ready. A view whose folders are all gone says so instead, with its edit.
 */
const ViewListing = memo(function ViewListing({ accounts, view }: { accounts: Account[]; view: ViewKey }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const grouped = useConversations()
  const { included } = useInboxSubfolders()
  const { only, quick } = useSearch({ from: '/mail', select: listingSearch, structuralSharing: true })
  const filters = useMemo(() => only ?? [], [only])
  const quickViews = useQuery(quickViewsQuery())
  const quickView = shownQuickView(quickViews.data, { view }, quick)
  const quickId = quickView?.id ?? null
  const narrowed = quickView !== null && quickView.query !== null
  const source = grouping(quickSource(viewSource(view, included, filters), quickView), grouped)
  const loadPage = useCallback(
    (cursor: string | null, signal: AbortSignal) => viewMessages(view, cursor, signal, viewOptions(view, grouped, included, filters, quickId)),
    [view, grouped, included, filters, quickId],
  )
  const saved = useQuery(viewsQuery()).data
  const shown = viewOf(view, saved)
  const { folders } = useTriage()
  const scopes = useMemo(() => {
    const lists = (id: AccountId): MailFolder[] | undefined => loadedFolders(folders[id])
    return shown === undefined ? [] : viewScopes(shown, accounts, included ? lists : null, lists)
  }, [shown, accounts, included, folders])
  // Its folders are kept fresh while it is shown, as a folder shown is.
  useLiveViewedFolders(useMemo(() => viewInterest(scopes, VIEWED_FOLDERS), [scopes]))
  const queryClient = useQueryClient()
  useLiveEvents((event) => {
    if (event.type === 'suggestion' || (event.type === 'sync' && event.state !== 'ready')) {
      return
    }
    const listed = loadedFolders(folders[event.account])
    const allMail = roleFolder(listed, 'all')
    // Without the account's folders, which name its All Mail, any of its changes may be the view's.
    const reads = scopes.some((scope) =>
      listed === undefined
        ? scope.accounts.includes(event.account)
        : scopeReads(scope, event.account, event.folder, allMail !== undefined && isSameFolder(allMail.path, event.folder)),
    )
    if (reads) {
      refreshLive(queryClient, messagesKey(source, null))
    }
  })
  const noFolders = shown !== undefined && !isBuiltInView(shown) && shown.sources?.length === 0
  return (
    <>
      {!noFolders && <ListBar place={{ view }} quickView={quickView} only={only} />}
      {!noFolders && quickView !== null && (
        <QuickViewStatus
          quickView={quickView}
          source={source}
          loadPage={loadPage}
          count={
            isRoleView(view)
              ? null
              : (signal) => countLeftOut({ view }, quickView.id, { subfolders: view === ALL_INBOXES && included, grouped }, signal)
          }
        />
      )}
      <LiveNotice />
      {noFolders ? (
        <NoFoldersNotice accounts={accounts} view={shown} />
      ) : quickViews.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('list.loading')}
        </p>
      ) : (
        <>
          <NotIndexedNotice source={source} loadPage={loadPage} />
          {(view === 'all_junk' || view === 'all_trash') && <IndexOffer view={view} source={source} loadPage={loadPage} />}
          <MessageList
            key={source}
            source={source}
            loadPage={loadPage}
            searching={false}
            filtered={only !== undefined || narrowed}
            holdRows={narrowed}
            view
            hidden={quickView?.hidden}
          />
        </>
      )}
    </>
  )
})

/**
 * Above a list: the quick views offered there, then the toggles that narrow it further, and
 * Refresh. Off the desktop layout one row, scrolled sideways when it does not fit.
 */
function ListBar({ place, quickView, only }: { place: Place | null; quickView: QuickView | null; only: readonly QuickFilter[] | undefined }): ReactElement {
  const quickViews = useQuery(quickViewsQuery())
  return (
    <>
      <div className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 not-desktop:overflow-x-auto not-desktop:[scrollbar-width:none] desktop:flex-wrap">
          <QuickViewsBar place={place} shown={quickView} />
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
          <QuickFilters only={only} />
          {place !== null && 'view' in place && place.view === ALL_INBOXES && <InboxSubfoldersButton />}
        </div>
        <RefreshButton />
      </div>
      {/* Read once, they stay in use though reading them again failed. */}
      {quickViews.isLoadingError && (
        <QuickViewsFailed
          onRetry={() => {
            void quickViews.refetch()
          }}
        />
      )}
    </>
  )
}

/** A quiet line while the live updates stream is down and being opened again. */
function LiveNotice(): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  return useLiveStatus() === 'reconnecting' ? (
    <p role="status" className="text-xs text-muted-foreground">
      {t('list.reconnecting')}
    </p>
  ) : null
}
