import { createElement, useId, useRef, useState, type ReactElement, type ReactNode, type SubmitEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, Bookmark, Eye, Folders, ListFilter, MoreHorizontal, Pencil, Plus, Search, Trash2, type LucideIcon } from 'lucide-react'

import type { Account, AccountId } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import {
  ALL_INBOXES,
  BUILT_IN_VIEWS,
  changeView,
  createFolderView,
  createView,
  deleteView,
  foldersUnread,
  isBuiltInView,
  isRoleView,
  MAX_VIEW_FOLDERS,
  ROLE_VIEWS,
  renameView,
  reorderViews,
  setIndexFolder,
  type BuiltInView,
  type MailFolder,
  type SavedView,
  type SearchQuery,
  type ViewKey,
  type ViewPage,
  type ViewSource,
} from '@/api/mail.ts'
import { useAccountName } from '@/accounts/accounts-context.ts'
import { useInboxSubfolders, useShownViews } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import type { SheetClose } from '@/components/ui/back-closes.ts'
import { Dialog } from '@/components/ui/dialog.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { cn } from '@/lib/utils.ts'

import { DefaultFilterDialog } from './default-filter.tsx'
import { criteriaProblem, filterOf } from './default-filters.ts'
import { Buttons } from './folder-dialogs.tsx'
import { folderTree, type FolderNode } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { mailErrorMessage } from './messages.ts'
import {
  ALL_MESSAGES_KEY,
  DEFAULT_FILTERS_KEY,
  defaultFiltersQuery,
  foldersUnreadKey,
  indexStatusKey,
  LIST_KEPT,
  messagesKey,
  useListedFolders,
  VIEWS_KEY,
  viewsQuery,
} from './queries.ts'
import { ALL_INBOXES_ICON, ROLE_ICONS } from './role-icons.ts'
import { isSameFolder, useAccountFolders } from './triage-context.ts'
import { builtInViewName, overlappingFolders, savableSearch, viewUnread, type CountedOnce, type ShownView } from './views.ts'

/** As the server keeps them: a name of 1-100 characters, trimmed. */
const MAX_VIEW_NAME = 100

/**
 * A refused save of a search as a view (`save`), save of a view of folders, new or changed
 * (`folders`), or change to a view (`change`: a rename, a delete, a reorder), in the reader's language.
 */
function viewErrorMessage(t: TFunction, failure: unknown, action: ViewAction): string {
  if (failure instanceof ApiRequestError) {
    switch (failure.code) {
      case 'view_name_taken':
        return t('views.errors.nameTaken')
      case 'too_many_views':
        return t('views.errors.tooMany')
      case 'invalid_argument':
        // The API names no field: a view of folders refused could be its name or its folders.
        return t(action === 'save' ? 'views.errors.invalid' : action === 'folders' ? 'views.errors.foldersInvalid' : 'views.errors.nameInvalid')
      case 'account_not_found':
        return t('views.errors.accountGone')
      case 'not_found':
        return t('views.notFound')
    }
  }
  return mailErrorMessage(t, failure, t(action === 'change' ? 'views.errors.changeFailed' : 'views.errors.failed'))
}

type ViewAction = 'save' | 'folders' | 'change'

type ViewDialog =
  | { kind: 'new' }
  | { kind: 'edit'; view: SavedView }
  | { kind: 'rename'; view: SavedView }
  | { kind: 'delete'; view: SavedView }
  | { kind: 'defaultFilter'; view: SavedView }

/**
 * The sidebar's views: the built-in views the user shows (*All inboxes*, then those by role, chosen
 * in "Show in sidebar") and their saved views, each opening its list, with the unread count of its
 * folders where they are listed already (none for a view by role, nor one keeping a search). "New
 * view" makes a view of folders; each saved view's menu edits a view of folders (its name and
 * folders, and the search it keeps in them) or renames a search, moves or deletes it.
 */
export function ViewsSection({
  accounts,
  accountId,
  current,
}: {
  accounts: Account[]
  /** The account shown, kept in the URL while a view is. */
  accountId: AccountId
  current: ViewKey | null
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const headingId = useId()
  const views = useQuery(viewsQuery())
  const ids = accounts.map((account) => account.id)
  // Every account's folders, listed once, so that the counts are whole without opening each.
  const listed = useListedFolders(ids, true)
  const { included } = useInboxSubfolders()
  const { shown, change: changeShown } = useShownViews()
  // A choice not saved yet, and the saves in turn: a second toggle before the first is saved
  // builds on it, and the server keeps the last.
  const pendingShown = useRef<readonly BuiltInView[] | null>(null)
  const savingShown = useRef<Promise<void>>(Promise.resolve())
  const [shownMenu, setShownMenu] = useState<HTMLElement | null>(null)
  const [menu, setMenu] = useState<{ view: SavedView; anchor: HTMLElement } | null>(null)
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | null>(null)
  const saved = views.data ?? []
  const { menuItems, newView, dialogs } = useViewActions({ accounts, accountId, current, onNotice: setNotice })
  const once = useCountedOnce(saved, ids, listed)

  function toggleShown(view: BuiltInView): void {
    setNotice(null)
    const base = pendingShown.current ?? shown
    const next = BUILT_IN_VIEWS.filter((each) => (each === view ? !base.includes(each) : base.includes(each)))
    pendingShown.current = next
    const saved = savingShown.current.then(() => changeShown(next))
    savingShown.current = saved.then(
      () => undefined,
      () => undefined,
    )
    void saved
      .catch(() => {
        setNotice({ text: t('views.errors.shownFailed'), alert: true })
      })
      .finally(() => {
        if (pendingShown.current === next) {
          pendingShown.current = null
        }
      })
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 pr-0.5 pl-2">
        <h2 id={headingId} className="text-sm font-medium">
          {t('views.title')}
        </h2>
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('views.showInSidebar')}
            aria-haspopup="menu"
            aria-expanded={shownMenu !== null}
            title={t('views.showInSidebar')}
            className="text-muted-foreground hover:text-foreground pointer-coarse:size-8"
            // The menu's click-outside does not see this press: a second click closes the menu.
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onClick={(event) => {
              setNotice(null)
              setShownMenu(shownMenu === null ? event.currentTarget : null)
            }}
          >
            <Eye aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('views.new')}
            title={t('views.new')}
            className="text-muted-foreground hover:text-foreground pointer-coarse:size-8"
            onClick={newView}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
      </div>
      <ul aria-labelledby={headingId} className="flex flex-col gap-px">
        {shown.map((view) => (
          <ViewRow
            key={view}
            view={view}
            name={builtInViewName(t, view)}
            accountId={accountId}
            current={current === view}
            unread={viewUnread(view, ids, listed, view === ALL_INBOXES && included)}
          />
        ))}
        {saved.map((view) => (
          <ViewRow
            key={view.id}
            view={view}
            name={view.name}
            accountId={accountId}
            current={current === view.id}
            unread={viewUnread(view, ids, listed, false, once)}
            onMenu={(anchor) => {
              setNotice(null)
              setMenu({ view, anchor })
            }}
          />
        ))}
      </ul>
      {views.status === 'error' && (
        <div className="flex flex-col items-start gap-2 px-2">
          <p role="alert" className="text-sm">
            {mailErrorMessage(t, views.error, t('views.loadFailed'))}
          </p>
          <Button variant="outline" size="sm" onClick={() => void views.refetch()}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      <div role="status" className="px-2 text-xs text-muted-foreground empty:hidden">
        {notice !== null && !notice.alert ? notice.text : null}
      </div>
      {notice?.alert === true && (
        <p role="alert" className="px-2 text-xs">
          {notice.text}
        </p>
      )}
      {shownMenu !== null && (
        <Menu
          label={t('views.showInSidebar')}
          anchor={shownMenu}
          items={BUILT_IN_VIEWS.map((view) => ({
            id: view,
            label: builtInViewName(t, view),
            icon: createElement(viewIcon(view), { 'aria-hidden': true }),
            checked: shown.includes(view),
            onSelect: () => {
              toggleShown(view)
            },
          }))}
          onClose={() => {
            setShownMenu(null)
          }}
        />
      )}
      {menu !== null && (
        <Menu
          label={t('views.actions', { name: menu.view.name })}
          anchor={menu.anchor}
          items={menuItems(menu.view)}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
      {dialogs}
    </section>
  )
}

/** What `useViewActions` offers. */
export interface ViewActions {
  menuItems: (view: SavedView) => MenuItem[]
  newView: () => void
  dialogs: ReactNode
}

/**
 * A saved view's actions for what is not the sidebar (the command palette): `children` lists them,
 * their dialogs open beside it.
 */
export function SavedViewActions({
  children,
  ...options
}: {
  accounts: Account[]
  accountId: AccountId
  current: ViewKey | null
  onNotice: (notice: { text: string; alert: boolean } | null) => void
  children: (actions: ViewActions) => ReactNode
}): ReactElement {
  const actions = useViewActions(options)
  return (
    <>
      {children(actions)}
      {actions.dialogs}
    </>
  )
}

/**
 * A saved view's actions, as its menu and the command palette run them: edit a view of folders
 * (its name and folders, and the search it keeps in them) or rename a search, its default filter,
 * move it up or down, delete it; `newView` makes a view of folders. `dialogs` renders the one open; what each did goes to `onNotice` (`null` as the next
 * starts). Deleting the view shown (`current`) goes to `accountId`'s inbox.
 */
function useViewActions({
  accounts,
  accountId,
  current,
  onNotice,
}: {
  accounts: Account[]
  accountId: AccountId
  current: ViewKey | null
  onNotice: (notice: { text: string; alert: boolean } | null) => void
}): ViewActions {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const views = useQuery(viewsQuery())
  const defaults = useQuery(defaultFiltersQuery())
  const [dialog, setDialog] = useState<ViewDialog | null>(null)
  const saved = views.data ?? []
  const open = (next: ViewDialog): void => {
    onNotice(null)
    setDialog(next)
  }

  async function move(view: SavedView, by: -1 | 1): Promise<void> {
    const order = saved.map((each) => each.id)
    const at = order.indexOf(view.id)
    const other = order[at + by]
    if (other === undefined) {
      return
    }
    order[at + by] = view.id
    order[at] = other
    onNotice(null)
    try {
      queryClient.setQueryData(VIEWS_KEY, await reorderViews(order))
    } catch (error) {
      onNotice({ text: viewErrorMessage(t, error, 'change'), alert: true })
      void views.refetch()
    }
  }

  function menuItems(view: SavedView): MenuItem[] {
    const at = saved.findIndex((each) => each.id === view.id)
    const items: MenuItem[] = [
      view.sources === null
        ? {
            id: 'rename',
            label: t('views.rename'),
            icon: <Pencil aria-hidden="true" />,
            onSelect: () => {
              open({ kind: 'rename', view })
            },
          }
        : {
            id: 'edit',
            label: t('views.edit'),
            icon: <Pencil aria-hidden="true" />,
            onSelect: () => {
              open({ kind: 'edit', view })
            },
          },
    ]
    items.push({
      id: 'defaultFilter',
      label: t('defaultFilter.menu'),
      icon: <ListFilter aria-hidden="true" />,
      onSelect: () => {
        open({ kind: 'defaultFilter', view })
      },
    })
    if (at > 0) {
      items.push({ id: 'moveUp', label: t('views.moveUp'), icon: <ArrowUp aria-hidden="true" />, onSelect: () => void move(view, -1) })
    }
    if (at < saved.length - 1) {
      items.push({ id: 'moveDown', label: t('views.moveDown'), icon: <ArrowDown aria-hidden="true" />, onSelect: () => void move(view, 1) })
    }
    items.push({
      id: 'delete',
      label: t('views.delete'),
      icon: <Trash2 aria-hidden="true" />,
      destructive: true,
      onSelect: () => {
        open({ kind: 'delete', view })
      },
    })
    return items
  }

  function done(kind: 'rename' | 'delete', view: SavedView): void {
    setDialog(null)
    if (kind === 'rename') {
      queryClient.setQueryData<SavedView[]>(VIEWS_KEY, (old) => old?.map((each) => (each.id === view.id ? view : each)))
      onNotice({ text: t('views.renamed', { name: view.name }), alert: false })
      return
    }
    queryClient.setQueryData<SavedView[]>(VIEWS_KEY, (old) => old?.filter((each) => each.id !== view.id))
    // Its default filter went with it.
    void queryClient.invalidateQueries({ queryKey: DEFAULT_FILTERS_KEY })
    onNotice({ text: t('views.deleted', { name: view.name }), alert: false })
    if (current === view.id) {
      void navigate({ to: '/mail', search: { account: accountId } })
    }
  }

  const dialogs = (
    <>
      {(dialog?.kind === 'new' || dialog?.kind === 'edit') && (
        <ViewFoldersDialog
          accounts={accounts}
          view={dialog.kind === 'edit' ? dialog.view : null}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={(view) => {
            setDialog(null)
            if (dialog.kind === 'edit') {
              onNotice({ text: t('views.saved', { name: view.name }), alert: false })
            }
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <RenameViewDialog
          view={dialog.view}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={(view) => {
            done('rename', view)
          }}
        />
      )}
      {dialog?.kind === 'defaultFilter' && !defaults.isPending && (
        <DefaultFilterDialog
          target={{ view: dialog.view.id }}
          name={dialog.view.name}
          current={filterOf(defaults.data, { view: dialog.view.id })?.query ?? null}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={(line) => {
            setDialog(null)
            const name = dialog.view.name
            onNotice({ text: line === null ? t('defaultFilter.cleared', { name }) : t('defaultFilter.set', { name }), alert: false })
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteViewDialog
          view={dialog.view}
          onCancel={() => {
            setDialog(null)
          }}
          onDone={() => {
            done('delete', dialog.view)
          }}
        />
      )}
    </>
  )
  return {
    menuItems,
    newView: () => {
      open({ kind: 'new' })
    },
    dialogs,
  }
}

/** A view's icon: its role's, *All inboxes*' stack, folders for a view of folders, else (a search, in its folders too) a search. */
function viewIcon(view: ShownView): LucideIcon {
  return isRoleView(view) ? ROLE_ICONS[ROLE_VIEWS[view]] : view === ALL_INBOXES ? ALL_INBOXES_ICON : view.query === null ? Folders : Search
}

function ViewRow({
  view,
  name,
  accountId,
  current,
  unread,
  onMenu,
}: {
  view: ShownView
  name: string
  accountId: AccountId
  current: boolean
  unread: number | null
  /** Opens the view's menu under the given button; none for a built-in view. */
  onMenu?: (anchor: HTMLElement) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const key: ViewKey = isBuiltInView(view) ? view : view.id
  const counted = unread !== null && unread > 0
  return (
    <li
      className={cn(
        'group/row flex items-center rounded-md',
        current ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      <Link
        to="/mail"
        search={{ account: accountId, view: key }}
        aria-current={current ? 'page' : undefined}
        aria-label={counted ? `${name}, ${t('folders.unread', { count: unread })}` : name}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pr-2 pl-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {createElement(viewIcon(view), { 'aria-hidden': true, className: 'size-4 shrink-0' })}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {counted && (
          <span aria-hidden="true" className="text-xs font-medium tabular-nums text-foreground">
            {unread}
          </span>
        )}
      </Link>
      {onMenu !== undefined && (
        <button
          type="button"
          aria-label={t('views.actions', { name })}
          aria-haspopup="menu"
          title={t('views.more')}
          // The menu's click-outside does not see this press: a second click closes the menu.
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            onMenu(event.currentTarget)
          }}
          className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground pointer-coarse:opacity-100"
        >
          <MoreHorizontal aria-hidden="true" className="size-4" />
        </button>
      )}
    </li>
  )
}

/** The name field of a view's dialog, with what is wrong with it once the user tried to save. */
function NameField({ id, value, error, onChange }: { id: string; value: string; error: string | null; onChange: (value: string) => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t('views.name')}
      </label>
      <Input
        id={id}
        value={value}
        maxLength={MAX_VIEW_NAME}
        autoComplete="off"
        aria-invalid={error !== null || undefined}
        aria-describedby={error === null ? undefined : `${id}-error`}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
      {error !== null && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * A name dialog's form: the trimmed name sent to `save`, a refusal said in it. `save` takes the
 * dialog's `close` (`ResponsiveDialog`), to close it before what follows a save.
 */
function useNameForm(
  initial: string,
  action: ViewAction,
  save: (name: string, close: SheetClose) => Promise<void>,
  other?: OtherField,
): {
  id: string
  name: string
  setName: (name: string) => void
  error: string | null
  failure: string | null
  busy: boolean
  submit: (event: SubmitEvent<HTMLFormElement>, close: SheetClose) => void
} {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  const [name, setName] = useState(initial)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const missing = name.trim() === ''
  const submit = (event: SubmitEvent<HTMLFormElement>, close: SheetClose): void => {
    event.preventDefault()
    // Not the search form's, which a dialog opened from it is portalled out of.
    event.stopPropagation()
    setTouched(true)
    const invalid = other?.invalid() ?? null
    if (missing || invalid !== null) {
      document.getElementById(missing ? id : (invalid ?? id))?.focus()
      return
    }
    if (busy) {
      return
    }
    setBusy(true)
    setFailure(null)
    save(name.trim(), close).catch((error: unknown) => {
      if (other?.refused(error) !== true) {
        setFailure(viewErrorMessage(t, error, action))
      }
      setBusy(false)
    })
  }
  return { id, name, setName, error: touched && missing ? t('views.errors.nameMissing') : null, failure, busy, submit }
}

/** A field of a view's form besides its name, checked as it is submitted and owning the refusals about it. */
interface OtherField {
  /** The id of the field to focus when it cannot be saved as it is (its problem then shown); else `null`. */
  invalid: () => string | null
  /** Whether a refusal of the save is about the field, which then shows it. */
  refused: (failure: unknown) => boolean
}

function Failure({ text }: { text: string | null }): ReactElement | null {
  return text === null ? null : (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  )
}

function RenameViewDialog({ view, onCancel, onDone }: { view: SavedView; onCancel: () => void; onDone: (view: SavedView) => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const form = useNameForm(view.name, 'change', async (name, close) => {
    const renamed = name === view.name ? view : await renameView(view.id, name)
    close(() => {
      onDone(renamed)
    })
  })
  const title = t('views.renameTitle', { name: view.name })
  return (
    <ResponsiveDialog label={title} busy={form.busy} onCancel={onCancel}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            form.submit(event, close)
          }}
          className="flex w-80 max-w-full flex-col gap-3"
        >
          <h2 className="text-base font-medium">{title}</h2>
          <NameField id={form.id} value={form.name} error={form.error} onChange={form.setName} />
          <Failure text={form.failure} />
          <Buttons
            cancel={t('views.cancel')}
            confirm={t('views.renameConfirm')}
            disabled={form.busy}
            busy={form.busy}
            onCancel={() => {
              close()
            }}
          />
        </form>
      )}
    </ResponsiveDialog>
  )
}

function DeleteViewDialog({ view, onCancel, onDone }: { view: SavedView; onCancel: () => void; onDone: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const cancel = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const title = t('views.deleteTitle', { name: view.name })

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (busy) {
      return
    }
    setBusy(true)
    setFailure(null)
    deleteView(view.id).then(onDone, (error: unknown) => {
      setFailure(viewErrorMessage(t, error, 'change'))
      setBusy(false)
    })
  }

  return (
    <Dialog label={title} onCancel={onCancel}>
      <form noValidate onSubmit={submit} className="flex w-80 max-w-full flex-col gap-3">
        <h2 className="text-base font-medium">{title}</h2>
        <p className="text-sm text-muted-foreground">{t('views.deleteNote')}</p>
        <Failure text={failure} />
        <Buttons
          cancel={t('views.cancel')}
          confirm={t('views.deleteConfirm')}
          disabled={busy}
          destructive
          onCancel={onCancel}
          cancelRef={cancel}
        />
      </form>
    </Dialog>
  )
}

/** What is wrong with `line` as the search a view of folders keeps, in the reader's language; `null` for none (empty) or one it can keep. */
function searchProblem(t: TFunction, line: string): string | null {
  return line.trim() === '' ? null : criteriaProblem(t, line, { scope: t('views.errors.searchScope'), text: t('views.errors.searchText') })
}

/** Whether `sources` names the folder `folder` of `account`. */
function names(sources: readonly ViewSource[], account: AccountId, folder: string): boolean {
  return sources.some((source) => source.account_id === account && isSameFolder(source.folder, folder))
}

function sameSources(a: readonly ViewSource[], b: readonly ViewSource[]): boolean {
  return a.length === b.length && a.every((source) => names(b, source.account_id, source.folder))
}

/**
 * A view of folders made (`view` null) or edited: its name and its folders, picked from each
 * account's folder tree, one to `MAX_VIEW_FOLDERS` of them, and the search it keeps in them, if any
 * (empty, it lists the folders whole), checked as typed as the server would. A new view opens once
 * saved; a changed one's list is read again.
 */
export function ViewFoldersDialog({
  accounts,
  view,
  onCancel,
  onDone,
}: {
  accounts: Account[]
  view: SavedView | null
  onCancel: () => void
  onDone: (view: SavedView) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState<ViewSource[]>(view?.sources ?? [])
  const [line, setLine] = useState(view?.query ?? '')
  const [lineTouched, setLineTouched] = useState(false)
  const [lineRefused, setLineRefused] = useState<string | null>(null)
  const lineId = useId()
  const problem = searchProblem(t, line)
  const lineError = lineRefused ?? (lineTouched ? problem : null)
  const searchField: OtherField = {
    invalid: () => {
      setLineTouched(true)
      return problem === null ? null : lineId
    },
    refused: (failure) => {
      if (!(failure instanceof ApiRequestError && failure.code === 'invalid_argument' && failure.field('field') === 'query')) {
        return false
      }
      setLineRefused(searchProblem(t, line) ?? t('views.errors.searchRefused'))
      document.getElementById(lineId)?.focus()
      return true
    },
  }
  const form = useNameForm(view?.name ?? '', 'folders', async (name, close) => {
    const query = line.trim() === '' ? null : line.trim()
    if (view === null) {
      const made = query === null ? await createFolderView(name, chosen) : await createView(name, query, false, chosen)
      queryClient.setQueryData<SavedView[]>(VIEWS_KEY, (old) => (old === undefined ? undefined : [...old, made]))
      void queryClient.invalidateQueries({ queryKey: VIEWS_KEY })
      close(() => {
        onDone(made)
        void navigate({ to: '/mail', search: (previous) => ({ account: previous.account, view: made.id }) })
      })
      return
    }
    const refolded = !sameSources(chosen, view.sources ?? []) || query !== view.query
    // Folders and search are given together, the one left out being dropped; its subfolders kept.
    const kept = query === null ? {} : { query, ...(view.subfolders ? { subfolders: true } : {}) }
    const change = { ...(name === view.name ? {} : { name }), ...(refolded ? { sources: chosen, ...kept } : {}) }
    const changed = Object.keys(change).length === 0 ? view : await changeView(view.id, change)
    queryClient.setQueryData<SavedView[]>(VIEWS_KEY, (old) => old?.map((each) => (each.id === changed.id ? changed : each)))
    if (refolded) {
      // Read from the start, the rows loaded below the first page dropped: they may be of the
      // folders it no longer has, which a read again would keep below the rows still in it.
      const listed = new RegExp(`^view:${String(view.id)}(:|$)`)
      void queryClient.resetQueries({
        queryKey: ALL_MESSAGES_KEY,
        predicate: ({ queryKey }) => typeof queryKey[1] === 'string' && listed.test(queryKey[1]),
      })
    }
    close(() => {
      onDone(changed)
    })
  }, searchField)

  const title = view === null ? t('views.new') : t('views.editTitle', { name: view.name })
  return (
    <ResponsiveDialog label={title} size="lg" busy={form.busy} onCancel={onCancel}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            form.submit(event, close)
          }}
          className="flex flex-col gap-3"
        >
          <h2 className="text-base font-medium">{title}</h2>
          <NameField id={form.id} value={form.name} error={form.error} onChange={form.setName} />
          <FolderSourcesField accounts={accounts} legend={t('views.folders')} chosen={chosen} onChange={setChosen} />
          <p className="text-sm text-muted-foreground">{t('views.foldersNote')}</p>
          <div className="flex flex-col gap-1">
            <label htmlFor={lineId} className="text-sm font-medium">
              {t('views.search')}
            </label>
            <Input
              id={lineId}
              value={line}
              placeholder="is:unread"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={lineError !== null || undefined}
              aria-describedby={lineError === null ? `${lineId}-note` : `${lineId}-error ${lineId}-note`}
              onChange={(event) => {
                setLine(event.target.value)
                setLineRefused(null)
              }}
            />
            {lineError !== null && (
              <p id={`${lineId}-error`} className="text-sm text-destructive">
                {lineError}
              </p>
            )}
            <p id={`${lineId}-note`} className="text-sm text-muted-foreground">
              {t('views.searchNote')}
            </p>
          </div>
          <Failure text={form.failure} />
          <Buttons
            cancel={t('views.cancel')}
            confirm={view === null ? t('views.saveConfirm') : t('views.editConfirm')}
            disabled={form.busy || chosen.length === 0}
            busy={form.busy}
            onCancel={() => {
              close()
            }}
          />
        </form>
      )}
    </ResponsiveDialog>
  )
}

/**
 * Folders of any of the accounts, picked from each one's folder tree of checkboxes: one to
 * `MAX_VIEW_FOLDERS`, the count said under them. `everyFolder` offers an account's every folder
 * (`*`) as one choice, and every account's at once.
 */
export function FolderSourcesField({
  accounts,
  legend,
  chosen,
  onChange,
  everyFolder = false,
  fullNote,
}: {
  accounts: Account[]
  legend: string
  chosen: readonly ViewSource[]
  onChange: (sources: ViewSource[]) => void
  everyFolder?: boolean
  /** What the count says once no more can be checked: a view's own words by default. */
  fullNote?: string
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  const full = chosen.length >= MAX_VIEW_FOLDERS
  const everyAccount = accounts.length > 0 && accounts.every((account) => names(chosen, account.id, ALL_FOLDERS))

  function toggle(account: AccountId, folder: string, on: boolean): void {
    if (on && folder === ALL_FOLDERS) {
      // Every folder reads the account's named ones already: they go, and free their places.
      onChange([...chosen.filter((source) => source.account_id !== account), { account_id: account, folder }])
      return
    }
    onChange(
      on
        ? names(chosen, account, folder) || full
          ? [...chosen]
          : [...chosen, { account_id: account, folder }]
        : chosen.filter((source) => !(source.account_id === account && isSameFolder(source.folder, folder))),
    )
  }

  return (
    <fieldset aria-describedby={`${id}-count`} className="flex min-h-0 min-w-0 flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="flex max-h-[50dvh] flex-col gap-3 overflow-y-auto rounded-md border p-2 in-data-sheet:max-h-none">
        {everyFolder && accounts.length > 1 && (
          <label className="flex min-w-0 items-center gap-2 py-1 text-sm font-medium pointer-coarse:py-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={everyAccount}
              onChange={(event) => {
                onChange(
                  event.target.checked
                    ? [
                        ...accounts.map((account) => ({ account_id: account.id, folder: ALL_FOLDERS })),
                        ...chosen.filter((source) => !accounts.some((account) => account.id === source.account_id)),
                      ].slice(0, MAX_VIEW_FOLDERS)
                    : chosen.filter((source) => source.folder !== ALL_FOLDERS),
                )
              }}
            />
            <span className="truncate">{t('search.in.everyAccount')}</span>
          </label>
        )}
        {accounts.map((account) => (
          <AccountFolderChecks
            key={account.id}
            account={account}
            chosen={chosen}
            full={full}
            everyFolder={everyFolder}
            onToggle={(folder, on) => {
              toggle(account.id, folder, on)
            }}
          />
        ))}
      </div>
      <p id={`${id}-count`} aria-live="polite" className="text-xs text-muted-foreground">
        {chosen.length === 0
          ? t('views.noFolderChosen')
          : full
            ? (fullNote ?? t('views.foldersFull', { count: MAX_VIEW_FOLDERS }))
            : t('views.foldersChosen', { count: chosen.length })}
      </p>
    </fieldset>
  )
}

/** An account's every folder, as a search's `in:*`. */
const ALL_FOLDERS = '*'

/**
 * An account's folders as a tree of checkboxes, those that hold mail checkable; `full`, no more can
 * be checked; `everyFolder`, its every folder offered first: checking it clears the others, which
 * stay disabled while it is on (it reads them already).
 */
function AccountFolderChecks({
  account,
  chosen,
  full,
  everyFolder,
  onToggle,
}: {
  account: Account
  chosen: readonly ViewSource[]
  full: boolean
  everyFolder: boolean
  onToggle: (folder: string, on: boolean) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { state, retry } = useAccountFolders(account.id)
  const mine = chosen.filter((source) => source.account_id === account.id && source.folder !== ALL_FOLDERS)
  const all = names(chosen, account.id, ALL_FOLDERS)
  // Chosen folders the account's tree does not show (deleted or renamed elsewhere, or the tree
  // failed to load): listed checked, so that they can be unchecked.
  const unmatched =
    state.kind === 'loading'
      ? []
      : mine.filter(({ folder }) => state.kind === 'failed' || !state.value.some((each) => each.selectable && isSameFolder(each.path, folder)))
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="text-xs font-medium text-muted-foreground">{account.display_name}</legend>
      {(everyFolder || all) && (
        <label className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={all}
            disabled={full && !all}
            onChange={(event) => {
              onToggle(ALL_FOLDERS, event.target.checked)
            }}
          />
          <span className="truncate">{t('search.in.everyFolder')}</span>
        </label>
      )}
      {state.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('triage.loadingFolders')}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-sm text-destructive">
            {mailErrorMessage(t, state.error, t('triage.foldersFailed'))}
          </p>
          <Button variant="outline" size="xs" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {state.kind === 'loaded' && (
        <FolderChecks
          nodes={folderTree(state.value)}
          isChosen={(folder) => names(chosen, account.id, folder)}
          full={full}
          locked={all}
          onToggle={onToggle}
        />
      )}
      {unmatched.length > 0 && (
        <ul className="flex flex-col">
          {unmatched.map(({ folder }) => (
            <li key={folder} className="flex min-w-0">
              <label title={folder} className="flex min-w-0 items-center gap-2 py-1 text-sm text-muted-foreground pointer-coarse:py-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked
                  onChange={() => {
                    onToggle(folder, false)
                  }}
                />
                <span className="truncate">{t('views.folderMissing', { folder })}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  )
}

function FolderChecks({
  nodes,
  isChosen,
  full,
  locked = false,
  onToggle,
}: {
  nodes: readonly FolderNode[]
  isChosen: (folder: string) => boolean
  full: boolean
  /** Every one disabled: the account's every folder is chosen. */
  locked?: boolean
  onToggle: (folder: string, on: boolean) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <ul className="flex flex-col">
      {nodes.map((node) => {
        const folder = node.folder?.selectable === true ? node.folder : null
        const checked = folder !== null && isChosen(folder.path)
        return (
          <li key={node.path} className="flex min-w-0 flex-col">
            {folder === null ? (
              <span title={node.path} className="truncate py-1 text-sm text-muted-foreground">
                {node.name}
              </span>
            ) : (
              <label title={node.path} className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={checked}
                  disabled={locked || (full && !checked)}
                  onChange={(event) => {
                    onToggle(folder.path, event.target.checked)
                  }}
                />
                <span className="truncate">{folder.role === null ? node.name : t(`roles.${folder.role}`)}</span>
              </label>
            )}
            {node.children.length > 0 && (
              <div className="pl-5">
                <FolderChecks nodes={node.children} isChosen={isChosen} full={full} locked={locked} onToggle={onToggle} />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** In place of the list of a view whose folders are all gone (deleted, or their account removed): saying so, with its edit. */
export function NoFoldersNotice({ accounts, view }: { accounts: Account[]; view: SavedView }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [editing, setEditing] = useState(false)
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-sm text-muted-foreground">{t('views.noFolders')}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setEditing(true)
        }}
      >
        {t('views.editView')}
      </Button>
      {editing && (
        <ViewFoldersDialog
          accounts={accounts}
          view={view}
          onCancel={() => {
            setEditing(false)
          }}
          onDone={() => {
            setEditing(false)
          }}
        />
      )}
    </div>
  )
}

/**
 * The unread counts of the views' Gmail folders that hold a message in common, each message once
 * (`foldersUnread`), read alongside the accounts' folders and again with them.
 */
function useCountedOnce(views: readonly ShownView[], accounts: readonly AccountId[], listed: (account: AccountId) => MailFolder[] | undefined): CountedOnce {
  const wanted = new Map<string, { account: AccountId; folders: string[] }>()
  for (const view of views) {
    for (const each of overlappingFolders(view, accounts, listed)) {
      wanted.set(JSON.stringify(foldersUnreadKey(each.account, each.folders)), each)
    }
  }
  const asked = [...wanted.values()]
  const counts = useQueries({
    queries: asked.map(({ account, folders }) => ({
      queryKey: foldersUnreadKey(account, folders),
      queryFn: ({ signal }: { signal: AbortSignal }) => foldersUnread(account, folders, signal),
    })),
  })
  return (account, folders) => {
    const at = asked.findIndex((each) => JSON.stringify(foldersUnreadKey(each.account, each.folders)) === JSON.stringify(foldersUnreadKey(account, folders)))
    return at < 0 ? undefined : counts[at]?.data
  }
}

/**
 * "Save as view" for the search shown: named in a dialog, kept as its line (with `subfolders`, its
 * folder's subfolders searched too, as they are now), then opened. A search for words or with
 * Gmail's syntax cannot be one, the index searching neither, nor can one in a view of folders,
 * which no line names: the button says so. A search in folders picked (`sources`) is kept as a
 * view of those folders, with its other terms the search it keeps in them.
 */
export function SaveViewButton({
  query,
  subfolders = false,
  className,
}: {
  query: SearchQuery
  subfolders?: boolean
  className?: string
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [open, setOpen] = useState(false)
  const savable = savableSearch(query)
  const kept = savable !== null
  const why = query.view === undefined ? 'views.cannotSave' : 'views.cannotSaveInView'
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className={cn('aria-disabled:opacity-50', className)}
        aria-disabled={!kept}
        title={kept ? undefined : t(why)}
        onClick={() => {
          if (kept) {
            setOpen(true)
          }
        }}
      >
        <Bookmark aria-hidden="true" />
        {t('views.save')}
      </Button>
      {/* Out of the search form: a form holds no other form. */}
      {open &&
        savable !== null &&
        createPortal(
          <SaveViewDialog
            line={savable.line}
            sources={savable.sources}
            subfolders={subfolders}
            onCancel={() => {
              setOpen(false)
            }}
          />,
          document.body,
        )}
    </>
  )
}

/** Names the search kept as a view: its `line`, the folders it searched (`sources`), a view of folders, or both: that line in those folders. */
function SaveViewDialog({
  line,
  sources,
  subfolders,
  onCancel,
}: {
  line: string | null
  sources: ViewSource[] | null
  subfolders: boolean
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const form = useNameForm('', line === null ? 'folders' : 'save', async (name, close) => {
    // The folders picked are searched without their subfolders.
    const view =
      line === null ? await createFolderView(name, sources ?? []) : await createView(name, line, sources === null && subfolders, sources ?? undefined)
    queryClient.setQueryData<SavedView[]>(VIEWS_KEY, (old) => (old === undefined ? undefined : [...old, view]))
    void queryClient.invalidateQueries({ queryKey: VIEWS_KEY })
    close(() => {
      void navigate({ to: '/mail', search: (previous) => ({ account: previous.account, view: view.id }) })
    })
  })
  const title = t('views.saveTitle')
  return (
    <ResponsiveDialog label={title} busy={form.busy} onCancel={onCancel}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            form.submit(event, close)
          }}
          className="flex w-80 max-w-full flex-col gap-3"
        >
          <h2 className="text-base font-medium">{title}</h2>
          <NameField id={form.id} value={form.name} error={form.error} onChange={form.setName} />
          <p className="text-sm text-muted-foreground">{t('views.saveNote')}</p>
          <Failure text={form.failure} />
          <Buttons
            cancel={t('views.cancel')}
            confirm={t('views.saveConfirm')}
            disabled={form.busy}
            busy={form.busy}
            onCancel={() => {
              close()
            }}
          />
        </form>
      )}
    </ResponsiveDialog>
  )
}

/**
 * The view's folders its first page left out, off the index or not ready yet: read from that
 * page as the list loads it (`source`, `loadPage`).
 */
export function NotIndexedNotice({
  source,
  loadPage,
}: {
  source: string
  loadPage: (cursor: string | null, signal: AbortSignal) => Promise<ViewPage>
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  const first = useQuery({
    queryKey: messagesKey(source, null),
    queryFn: ({ signal }) => loadPage(null, signal),
    // The list's triage and live merges may write the cached page again without it.
    select: (page: Partial<ViewPage>) => ({ left: page.not_indexed ?? [], limited: page.age_limited ?? [] }),
    ...LIST_KEPT,
  })
  const left = first.data?.left ?? []
  const limited = first.data?.limited ?? []
  if (left.length === 0 && limited.length === 0) {
    return null
  }
  const named = (sources: readonly ViewSource[]): string =>
    sources.map((each) => `${accountName(each.account_id)}: ${each.folder === '*' ? t('views.everyFolder') : each.folder}`).join('; ')
  return (
    <div role="status" className="flex flex-col text-xs text-muted-foreground">
      {left.length > 0 && <p>{t('views.notIndexed', { count: left.length, folders: named(left) })}</p>}
      {limited.length > 0 && <p>{t('views.ageLimited', { count: limited.length, folders: named(limited) })}</p>}
    </div>
  )
}

/**
 * Above *All junk* and *All trash*: while the view reads some accounts' folders live, as they are
 * off the index, an offer to index them (headers only, as the index keeps every folder), each
 * account's or all at once, and a link to the index settings that choose them; those switched on
 * already, which the index is still building, are only named.
 */
export function IndexOffer({
  view,
  source,
  loadPage,
}: {
  view: 'all_junk' | 'all_trash'
  source: string
  loadPage: (cursor: string | null, signal: AbortSignal) => Promise<ViewPage>
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ text: string; alert: boolean } | null>(null)
  const first = useQuery({
    queryKey: messagesKey(source, null),
    queryFn: ({ signal }) => loadPage(null, signal),
    // The list's triage and live merges may write the cached page again without it.
    select: (page: Partial<ViewPage>) => page.read_live ?? [],
    ...LIST_KEPT,
  })
  const read = first.data ?? []
  const live = read.filter((each) => !each.building)
  const building = read.filter((each) => each.building)
  // "Indexing started" says so while the folders are still read live (being built); a failure
  // stays until the next try.
  const said = outcome !== null && (outcome.alert || read.length > 0) ? outcome : null
  if (read.length === 0 && said === null) {
    return null
  }
  const accounts = [...new Set(live.map((each) => each.account_id))]

  async function index(folders: readonly ViewSource[]): Promise<void> {
    setBusy(true)
    setOutcome(null)
    try {
      for (const folder of folders) {
        await setIndexFolder(folder.account_id, folder.folder, true)
        void queryClient.invalidateQueries({ queryKey: indexStatusKey(folder.account_id) })
      }
      setOutcome({ text: t('views.offer.started'), alert: false })
    } catch (error) {
      setOutcome({ text: mailErrorMessage(t, error, t('views.offer.failed')), alert: true })
    } finally {
      setBusy(false)
      void queryClient.invalidateQueries({ queryKey: messagesKey(source, null) })
    }
  }

  const kind = view === 'all_junk' ? 'junk' : 'trash'
  return (
    <div className="flex flex-col items-start gap-2 rounded-md border px-3 py-2 text-sm">
      {live.length > 0 && (
        <>
          <p>{t(`views.offer.${kind}`, { count: accounts.length, accounts: accounts.map((each) => accountName(each)).join(', ') })}</p>
          <p className="text-xs text-muted-foreground">{t('views.offer.note')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void index(live)}>
              {accounts.length > 1 ? t('views.offer.indexAll') : t('views.offer.indexIt')}
            </Button>
            {accounts.length > 1 &&
              accounts.map((account) => (
                <Button
                  key={account}
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void index(live.filter((each) => each.account_id === account))}
                >
                  {t('views.offer.indexAccount', { account: accountName(account) })}
                </Button>
              ))}
            <Link to="/settings/accounts" hash="index" className="text-sm underline underline-offset-2">
              {t('views.offer.settings')}
            </Link>
          </div>
        </>
      )}
      {building.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('views.offer.building', { folders: building.map((each) => `${accountName(each.account_id)}: ${each.folder}`).join('; ') })}
        </p>
      )}
      {said !== null &&
        (said.alert ? (
          <p role="alert">{said.text}</p>
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            {said.text}
          </p>
        ))}
    </div>
  )
}
