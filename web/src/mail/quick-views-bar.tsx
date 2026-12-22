import { useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, Bookmark, ChevronDown, ListFilter, MoreHorizontal, Pencil, Pin, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import type { MessagePage, SearchQuery } from '@/api/mail.ts'
import { reorderQuickViews, setDefaultQuickView, type Place, type QuickView } from '@/api/quick-views.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'

import { MAIL_NS } from './i18n.ts'
import { useLongPress } from './long-press.ts'
import { useMailLayout } from './mail-layout.ts'
import { DeleteQuickViewDialog, QuickViewDialog } from './quick-view-dialogs.tsx'
import { defaultOf, filterLabel, isSamePlace, offeredIn, quickPlace, quickViewError, shownQuickView } from './quick-views.ts'
import { firstPageQuery, QUICK_VIEWS_KEY, quickViewsQuery } from './queries.ts'
import { useRefresh } from './refresh-context.ts'
import type { QuickChoice } from './route-search.ts'
import { useToast } from './toast-context.ts'
import { useTriage } from './triage-context.ts'
import { savableLine } from './views.ts'

/** On the desktop layout, how many quick views have their own button; the others are in *More*. */
const SHOWN = 4
/** How long a count of hidden messages is shown before it is read again, the list opened anew. */
const LEFT_OUT_STALE_MS = 60_000

type BarDialog = { kind: 'new' } | { kind: 'edit' | 'delete'; quickView: QuickView }
type BarMenu = { kind: 'more'; anchor: HTMLElement } | { kind: 'actions'; quickView: QuickView; anchor: HTMLElement }

/** Chooses the quick view `quickView` (`null`: *All*) for `place`'s list, for this visit: the URL names it unless the list opens so. */
function useChooseQuickView(place: Place | null): (quickView: QuickView | null) => void {
  const navigate = useNavigate()
  const own = defaultOf(useQuery(quickViewsQuery()).data, place)
  return (quickView) => {
    const quick: QuickChoice | undefined = quickView?.id === own?.id ? undefined : (quickView?.id ?? 'all')
    void navigate({ to: '/mail', search: (previous) => ({ ...previous, quick }) })
  }
}

/**
 * The quick views offered above `place`'s list as buttons, one at a time on (`shown`): *All*, the
 * list whole, then the user's in their order, then one to add another. On the desktop layout those past
 * the first few are in a *More* menu, but the one on. Each one's menu edits it, makes it
 * the list's default, moves or deletes it: under the ⋯ of the one on, a right click or a long press.
 */
export function QuickViewsBar({ place, shown }: { place: Place | null; shown: QuickView | null }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { show } = useToast()
  const wide = useMailLayout() === 'desktop'
  const all = useQuery(quickViewsQuery()).data
  const choose = useChooseQuickView(place)
  const press = useLongPress()
  const [menu, setMenu] = useState<BarMenu | null>(null)
  const [dialog, setDialog] = useState<BarDialog | null>(null)
  const offered = offeredIn(all, place)
  const buttons = wide ? offered.filter((each, at) => at < SHOWN || each.id === shown?.id) : offered
  const more = offered.filter((each) => !buttons.includes(each))

  async function change(act: () => Promise<QuickView[]>): Promise<void> {
    try {
      queryClient.setQueryData(QUICK_VIEWS_KEY, await act())
    } catch (error) {
      show({ message: quickViewError(t, error), tone: 'error' })
      void queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
    }
  }

  /** Puts `quickView` where `neighbour`, the one beside it here, is: those not offered here keep their order. */
  function move(quickView: QuickView, neighbour: QuickView): void {
    const order = (all ?? []).map((each) => each.id)
    const to = order.indexOf(neighbour.id)
    const rest = order.filter((id) => id !== quickView.id)
    void change(() => reorderQuickViews([...rest.slice(0, to), quickView.id, ...rest.slice(to)]))
  }

  function actions(quickView: QuickView): MenuItem[] {
    const at = offered.findIndex((each) => each.id === quickView.id)
    const before = offered[at - 1]
    const after = offered[at + 1]
    const isDefault = place !== null && quickView.default_in.some((each) => isSamePlace(each, place))
    return [
      {
        id: 'edit',
        label: t('quickViews.edit'),
        icon: <Pencil aria-hidden="true" />,
        onSelect: () => {
          setDialog({ kind: 'edit', quickView })
        },
      },
      ...(place === null
        ? []
        : [
            {
              id: 'default',
              label: t('quickViews.defaultHere'),
              icon: <Pin aria-hidden="true" />,
              checked: isDefault,
              onSelect: () => {
                // The list stays as it is shown: only how it opens changes.
                const quick = shown?.id ?? 'all'
                void navigate({ to: '/mail', search: (previous) => ({ ...previous, quick }), replace: true })
                void change(() => setDefaultQuickView(place, isDefault ? null : quickView.id))
              },
            },
          ]),
      ...(before === undefined
        ? []
        : [
            {
              id: 'moveLeft',
              label: t('quickViews.moveLeft'),
              icon: <ArrowLeft aria-hidden="true" />,
              onSelect: () => {
                move(quickView, before)
              },
            },
          ]),
      ...(after === undefined
        ? []
        : [
            {
              id: 'moveRight',
              label: t('quickViews.moveRight'),
              icon: <ArrowRight aria-hidden="true" />,
              onSelect: () => {
                move(quickView, after)
              },
            },
          ]),
      {
        id: 'delete',
        label: t('quickViews.delete'),
        icon: <Trash2 aria-hidden="true" />,
        destructive: true,
        onSelect: () => {
          setDialog({ kind: 'delete', quickView })
        },
      },
    ]
  }

  return (
    <div role="group" aria-label={t('quickViews.label')} className="flex min-w-0 shrink-0 gap-1 desktop:shrink desktop:flex-wrap">
      <Button
        type="button"
        variant={shown === null ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={shown === null}
        onClick={() => {
          choose(null)
        }}
      >
        {t('quickViews.all')}
      </Button>
      {buttons.map((each) => {
        const on = each.id === shown?.id
        const open = (anchor: HTMLElement): void => {
          setMenu((before) => (before?.kind === 'actions' && before.quickView.id === each.id ? null : { kind: 'actions', quickView: each, anchor }))
        }
        return (
          <QuickViewButton
            key={each.id}
            quickView={each}
            on={on}
            press={press}
            open={menu?.kind === 'actions' && menu.quickView.id === each.id}
            onChoose={() => {
              choose(each)
            }}
            onMenu={open}
          />
        )
      })}
      {more.length > 0 && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'more'}
          // The menu's click-outside does not see this press: a second click closes the menu.
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            setMenu(menu === null ? { kind: 'more', anchor: event.currentTarget } : null)
          }}
        >
          {t('quickViews.more')}
          <ChevronDown aria-hidden="true" />
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('quickViews.new')}
        title={t('quickViews.new')}
        onClick={() => {
          setDialog({ kind: 'new' })
        }}
      >
        <Plus aria-hidden="true" />
      </Button>
      {menu !== null && (
        <Menu
          key={menu.kind}
          label={menu.kind === 'more' ? t('quickViews.more') : t('quickViews.actions', { name: menu.quickView.name })}
          heading={menu.kind === 'more' ? undefined : menu.quickView.name}
          anchor={menu.anchor}
          items={
            menu.kind === 'more'
              ? more.map((each) => ({
                  id: String(each.id),
                  label: each.name,
                  icon: <SlidersHorizontal aria-hidden="true" />,
                  onSelect: () => {
                    choose(each)
                  },
                }))
              : actions(menu.quickView)
          }
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
      {(dialog?.kind === 'new' || dialog?.kind === 'edit') && (
        <QuickViewDialog
          quickView={dialog.kind === 'edit' ? dialog.quickView : null}
          place={place}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={(kept) => {
            setDialog(null)
            // A new one is shown at once, if it is offered here.
            if (dialog.kind === 'new' && offeredIn([kept], place).length > 0) {
              void navigate({ to: '/mail', search: (previous) => ({ ...previous, quick: kept.id }) })
            }
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteQuickViewDialog
          quickView={dialog.quickView}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={() => {
            setDialog(null)
          }}
        />
      )}
    </div>
  )
}

/** A quick view's button; the one on has its menu's beside it. */
function QuickViewButton({
  quickView,
  on,
  press,
  open,
  onChoose,
  onMenu,
}: {
  quickView: QuickView
  on: boolean
  press: ReturnType<typeof useLongPress>
  /** Whether its menu is open. */
  open: boolean
  onChoose: () => void
  onMenu: (anchor: HTMLElement) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [button, setButton] = useState<HTMLButtonElement | null>(null)
  const held = press.bind(() => {
    if (button !== null) {
      onMenu(button)
    }
  })
  return (
    <span className="flex min-w-0 shrink-0">
      <Button
        ref={setButton}
        type="button"
        variant={on ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={on}
        className={on ? 'rounded-r-none pr-1 pointer-coarse:select-none' : 'pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]'}
        {...held}
        onContextMenu={(event) => {
          // Shift+right-click keeps the browser's own menu.
          if (!event.shiftKey) {
            event.preventDefault()
            onMenu(event.currentTarget)
          }
        }}
        onClick={onChoose}
      >
        <span className="max-w-40 truncate">{quickView.name}</span>
      </Button>
      {on && (
        <Button
          type="button"
          variant="secondary"
          size="icon-xs"
          className="rounded-l-none"
          aria-label={t('quickViews.actions', { name: quickView.name })}
          aria-haspopup="menu"
          aria-expanded={open}
          title={t('quickViews.menu')}
          // The menu's click-outside does not see this press: a second click closes the menu.
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            onMenu(event.currentTarget)
          }}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      )}
    </span>
  )
}

/**
 * Under the buttons, what the quick view on does that its rows do not say: the filter it narrows
 * the list by and, once counted, how many messages it leaves out, as the list is read without its
 * toggles; and that the list is not oldest first though it asks so. The count is
 * read with the list, again once a minute old, at each Refresh and after a bulk action, never
 * at each live update.
 */
export function QuickViewStatus({
  quickView,
  source,
  loadPage,
  count,
}: {
  quickView: QuickView
  /** The list's source: its count is read again with its first page. */
  source: string
  loadPage: (cursor: string | null, signal: AbortSignal) => Promise<MessagePage>
  /** Counts what the filter leaves out; `null` when it is not counted (a search, a view by role). */
  count: ((signal: AbortSignal) => Promise<number>) | null
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const { refreshes } = useRefresh()
  const { bulkActions } = useTriage()
  const counted = count !== null && quickView.query !== null
  const leftOut = useQuery({
    // Apart from the list's pages, which live updates read again.
    queryKey: ['mail-quick-view-left-out', source, refreshes + bulkActions],
    queryFn: ({ signal }) => (count === null ? Promise.resolve(0) : count(signal)),
    enabled: counted,
    staleTime: LEFT_OUT_STALE_MS,
    // The count before a refresh stays on show while it is read again: the same list's only.
    placeholderData: (previous, before) => (counted && before?.queryKey[1] === source ? previous : undefined),
  }).data
  const order = useQuery({ ...firstPageQuery(source, loadPage), select: (page: MessagePage) => page.order }).data
  const unsorted = quickView.order === 'oldest' && order === 'newest'
  if (quickView.query === null && !unsorted) {
    return null
  }
  return (
    <div role="status" className="flex min-w-0 flex-col text-xs text-muted-foreground">
      {quickView.query !== null && (
        <p className="flex min-w-0 items-center gap-1">
          <ListFilter aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate" title={quickView.query}>
            {t('quickViews.status', { filter: filterLabel(t, quickView.query) })}
            {leftOut !== undefined && leftOut > 0 && ` · ${t('quickViews.leftOut', { count: leftOut })}`}
          </span>
        </p>
      )}
      {unsorted && <p>{t('quickViews.notOldest')}</p>}
    </div>
  )
}

/** When the quick views could not be read: the list is shown whole meanwhile. */
export function QuickViewsFailed({ onRetry }: { onRetry: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <div className="flex flex-wrap items-center gap-2 self-start text-xs text-muted-foreground">
      <span role="status">{t('quickViews.failedToLoad')}</span>
      <Button type="button" variant="outline" size="xs" onClick={onRetry}>
        {t('auth.retry')}
      </Button>
    </div>
  )
}

/**
 * "Save as quick view" for the search shown: its terms (without where it searches),
 * with the filter of the quick view it was searched under, fill a new one's filter, shown once saved on the list that was searched. A search the index cannot answer
 * (words, Gmail's syntax) cannot be one.
 */
export function SaveAsQuickView({ accountId, folder, query }: { accountId: AccountId; folder: string; query: SearchQuery }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const place = quickPlace(accountId, folder, query, undefined)
  const under = shownQuickView(useQuery(quickViewsQuery()).data, place, useSearch({ from: '/mail', select: (search) => search.quick }))?.query
  const terms = savableLine({ ...query, account: undefined, folder: undefined, view: undefined, sources: undefined })
  if (terms === null) {
    return null
  }
  // An OR there is of its own terms only.
  const line = under == null ? terms : `${terms} ${/\bOR\b|\{/.test(under) ? `(${under})` : under}`
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => {
          setOpen(true)
        }}
      >
        <Bookmark aria-hidden="true" />
        {t('quickViews.saveSearch')}
      </Button>
      {/* Out of the search form: a form holds no other form. */}
      {open &&
        createPortal(
          <QuickViewDialog
            quickView={null}
            place={place}
            line={line}
            onCancel={() => {
              setOpen(false)
            }}
            onDone={(made) => {
              setOpen(false)
              void navigate({
                to: '/mail',
                search: (previous) => {
                  const list = place === null ? previous : 'view' in place ? { account: accountId, view: place.view } : place
                  return { account: list.account, folder: 'folder' in list ? list.folder : undefined, view: 'view' in list ? list.view : undefined, quick: made.id }
                },
              })
            }}
          />,
          document.body,
        )}
    </>
  )
}
