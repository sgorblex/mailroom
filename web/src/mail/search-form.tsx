import { useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from '@tanstack/react-router'
import { CircleHelp, ListFilter, Search, X } from 'lucide-react'

import type { AccountId, Account } from '@/api/accounts.ts'
import { isRoleView, SEARCH_FLAG_FIELDS, type SearchQuery, type ViewSource } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { buttonVariants } from '@/components/ui/button-variants.ts'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'

import { useFiltersOffered } from './filter-draft.ts'
import { SaveViewButton } from './saved-views.tsx'
import { SearchBox } from './search-box.tsx'
import { SearchHelpDialog } from './search-help.tsx'
import { SearchInDialog } from './search-in.tsx'
import { ALL_MAIL, searchedIn, sourcesLabel, type SearchScope } from './search-scope.ts'
import { SaveAsQuickView } from './quick-views-bar.tsx'
import { listQuery, type QuickFilter } from './route-search.ts'
import { MAIL_NS } from './i18n.ts'
import { builtInViewName } from './views.ts'
import {
  accountTerm,
  appended,
  flagValues,
  groupsOf,
  lineOf,
  lineOfNode,
  namedAccount,
  parseSearch,
  parts,
  readLeniently,
  termField,
  withField,
  withoutTerm,
  type AccountChoice,
  type Part,
  type SearchField,
  type Term,
} from './search-syntax.ts'

const ALL = '*'
/** The account select's choice of the open view's folders. */
const IN_VIEW = 'view'
const selectClass = 'h-9 w-full rounded-md border bg-transparent px-2 text-sm'
const TEXT_FIELDS = ['from', 'to', 'subject'] as const
const DATE_FIELDS = ['since', 'before'] as const

/**
 * The line a search in the URL is written as: its account and folder only when they are not the
 * scope's, which a line without them searches.
 */
function lineOfQuery(query: SearchQuery | undefined, accounts: Account[], scope: SearchScope): string {
  if (query === undefined) {
    return scope.line
  }
  const searched = searchedIn(query)
  // Beside a view's folders, any account and folder are written.
  const own = scope.view === null ? scope : null
  const { from, to, subject, text, since, before, unread, flagged, handled, has_attachment } = query
  return lineOf({
    where: groupsOf(query.query) ?? undefined,
    from,
    to,
    subject,
    text,
    since,
    before,
    unread,
    flagged,
    handled,
    has_attachment,
    account: searched === null || searched.account === own?.account ? undefined : accountTerm(accounts, searched.account),
    folder: searched === null || searched.folder === own?.folder ? undefined : searched.folder,
  })
}

/**
 * A search over one account or all. The box takes the search syntax (`from:ada is:unread
 * invoice`), read as the user types and completed as it is (`SearchBox`), a guide to it beside
 * (`SearchHelpDialog`): its terms show as chips, removed by a click, and "More
 * options" holds the same search as a form, every change written back into the line. Gmail's own
 * search sits only in the form. A line naming no account or folder searches where it was started
 * (`scope`), said beside the box, which widens it to all mail and back. A search shown can become a filter, where the instance runs them.
 * Remounted (by key) when the search in the URL changes, so it always shows the search the list
 * is showing. `compact`, the box and its buttons share one row, what else it shows under them.
 * *Search in* (under More options) picks folders of any of the accounts to search together in place
 * of the line's account and folder: a chip names them, removed as the line's terms are.
 */
export function SearchForm({
  accounts,
  accountId,
  folder,
  scope: started,
  query,
  only,
  compact = false,
}: {
  accounts: Account[]
  accountId: AccountId
  folder: string
  /** Where a search starts: the folder or the view open; `null` until it is known, when none does. */
  scope: SearchScope | null
  query: SearchQuery | undefined
  /** The quick filters on: a search kept as a view keeps them as its own terms. */
  only?: readonly QuickFilter[] | undefined
  /** On one row with the box, the rest wrapping under it: with the reading pane below the list. */
  compact?: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const filters = useFiltersOffered()
  const id = useId()
  const box = useRef<HTMLInputElement>(null)
  const scope = started ?? ALL_MAIL
  const [line, setLine] = useState(() => lineOfQuery(query, accounts, scope))
  const [gmailQuery, setGmailQuery] = useState(query?.gmail_query ?? '')
  const [sources, setSources] = useState<ViewSource[] | null>(query?.sources ?? null)
  const [picking, setPicking] = useState(false)
  const [helping, setHelping] = useState(false)
  // An example the guide added: the box takes the focus once the guide is gone.
  const refocus = useRef(false)
  const [expanded, setExpanded] = useState(
    query !== undefined && Object.keys(query).some((key) => !['text', 'account', 'folder', 'view', 'query', 'sources'].includes(key)),
  )

  const lexed = parts(line)
  const result = parseSearch(line)
  // Groups the form cannot show: its criteria wait for the box.
  const grouped = result.ok && result.parsed.where !== undefined
  // A line at fault still fills the form: as far as it can be read.
  const shown = result.ok ? result.parsed : readLeniently(line)
  const choice: AccountChoice =
    shown.account === undefined ? { ok: true, account: scope.account } : namedAccount(accounts, shown.account)
  const searchedAccount = choice.ok ? choice.account : ''
  const searchedFolder = shown.folder ?? scope.folder
  // A view's folders, until the line names an account or a folder of its own.
  const inView = sources === null && scope.view !== null && shown.account === undefined && shown.folder === undefined
  const inScope = sources === null && (scope.view === null ? searchedAccount === scope.account && searchedFolder === scope.folder : inView)
  const everywhere = sources === null && !inView && searchedAccount === ALL && searchedFolder === ALL
  // The folders picked say where: the line names no account or folder beside them.
  const named = sources !== null && (shown.account !== undefined || shown.folder !== undefined)
  const problem = !result.ok
    ? t(`search.errors.${result.code}`, { key: result.key, options: flagValues(result.key ?? '').join(', ') })
    : named
      ? t('search.errors.sources_and_scope')
      : choice.ok
        ? null
        : t(`search.errors.${choice.code}`)

  useEffect(() => {
    // On a phone the example comes once the sheet is gone, after `helping`: the line it changes
    // brings the focus back then.
    if (!helping && refocus.current) {
      refocus.current = false
      const input = box.current
      input?.focus()
      input?.setSelectionRange(input.value.length, input.value.length)
    }
  }, [helping, line])

  function set(field: Exclude<SearchField, 'text' | 'where'>, value: string | boolean | undefined): void {
    const next = withField(line, field, value)
    if (next !== null) {
      setLine(next)
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault()
    run(line, sources)
  }

  /**
   * Searches `asked`, in the folders `picked` when there are; a line at fault, one naming an
   * account or a folder beside them, or a scope not known yet, only takes the cursor to the box.
   */
  function run(asked: string, picked: ViewSource[] | null): void {
    const read = parseSearch(asked)
    const account: AccountChoice | null = !read.ok
      ? null
      : read.parsed.account === undefined
        ? { ok: true, account: scope.account }
        : namedAccount(accounts, read.parsed.account)
    const beside = read.ok && picked !== null && (read.parsed.account !== undefined || read.parsed.folder !== undefined)
    if (started === null || !read.ok || account?.ok !== true || beside) {
      box.current?.focus()
      return
    }
    const { parsed } = read
    const q: SearchQuery =
      picked !== null
        ? { sources: picked }
        : scope.view !== null && parsed.account === undefined && parsed.folder === undefined
          ? { view: scope.view.id }
          : { account: account.account, folder: parsed.folder ?? scope.folder }
    for (const key of ['text', ...TEXT_FIELDS, ...DATE_FIELDS] as const) {
      const value = parsed[key]?.trim()
      if (value) {
        q[key] = value
      }
    }
    if (gmailQuery.trim() !== '') {
      q.gmail_query = gmailQuery.trim()
    }
    if (parsed.where !== undefined) {
      q.query = lineOfNode(parsed.where)
    }
    for (const key of SEARCH_FLAG_FIELDS) {
      if (parsed[key] !== undefined) {
        q[key] = parsed[key]
      }
    }
    void navigate({
      to: '/mail',
      search: (previous) => ({ account: previous.account, folder: previous.folder, sub: previous.sub, view: previous.view, quick: previous.quick, q }),
    })
  }

  /** Searches the line in another account and folder: the scope's own when not given. */
  function runIn(account: string | undefined, searched: string | undefined): void {
    const moved = withField(line, 'account', account)
    const next = moved === null ? null : withField(moved, 'folder', searched)
    if (next === null) {
      box.current?.focus()
      return
    }
    setLine(next)
    setSources(null)
    run(next, null)
  }

  /** Searches in the folders picked (`null`: the line's own scope), the line's account and folder dropped, as *Search all mail* searches at once; none picked and nothing asked, only the scope goes back. */
  function searchIn(picked: ViewSource[] | null): void {
    setSources(picked)
    let next = line
    if (picked !== null) {
      const moved = withField(line, 'account', undefined)
      const dropped = moved === null ? null : withField(moved, 'folder', undefined)
      if (dropped !== null) {
        next = dropped
        setLine(dropped)
      }
    }
    if (picked !== null || next.trim() !== '') {
      run(next, picked)
    }
  }

  /** Where an account and a folder search, named. */
  function placeName(account: string, searched: string): string {
    if (account === ALL && searched === ALL) {
      return t('search.allMail')
    }
    if (account === ALL && searched.toUpperCase() === 'INBOX') {
      return t('views.allInboxes')
    }
    const name = folderLabel(searched)
    const place =
      scope.subfolders && account === scope.account && searched === scope.folder ? t('search.withSubfolders', { folder: name }) : name
    const of = account === ALL ? t('search.accountAll') : accounts.find((each) => String(each.id) === account)?.display_name
    return of === undefined || accounts.length < 2 ? place : t('search.place', { folder: place, account: of })
  }

  function folderLabel(path: string): string {
    return path === ALL ? t('search.folderAll') : path.toUpperCase() === 'INBOX' ? t('search.folderInbox') : path
  }

  /** Back to the open view's folders: neither an account nor a folder named. */
  function chooseView(): void {
    const next = withField(line, 'account', undefined)
    const kept = next === null ? null : withField(next, 'folder', undefined)
    if (kept !== null) {
      setLine(kept)
    }
  }

  /** What a chip says: the criterion and its value, in the form's words. */
  function chipLabel(term: Term): string {
    const field = termField(term)
    const raw = line.slice(term.start, term.end)
    if (field === null) {
      return raw
    }
    if (field === 'text') {
      return term.value
    }
    if ((SEARCH_FLAG_FIELDS as readonly string[]).includes(field)) {
      return field === 'unread' && term.value.toLowerCase() === 'read' ? t('search.read') : t(`search.${field}`)
    }
    let value = term.value
    if (field === 'folder') {
      value = folderLabel(value)
    } else if (field === 'account') {
      const named = namedAccount(accounts, value)
      value = !named.ok
        ? value
        : named.account === ALL
          ? t('search.accountAll')
          : (accounts.find((account) => String(account.id) === named.account)?.display_name ?? value)
    }
    return t('search.chip', { name: t(`search.${field}`), value })
  }

  /** What a chip of a group says: its terms' chips, joined by "or", "not" before a negation. */
  function partLabel(part: Part): string {
    switch (part.kind) {
      case 'term':
        return chipLabel(part.term)
      case 'group':
        return `(${partLabel(part.part)})`
      case 'not':
        return t('search.not', { term: partLabel(part.part) })
      case 'and':
        return part.parts.map(partLabel).join(t('search.and'))
      case 'or':
        return part.parts.map(partLabel).join(t('search.or'))
    }
  }

  // The folder shown is offered, next to the inbox and every folder; in the account shown, it
  // takes its subfolders along.
  const shownLabel = folderLabel(scope.folder)
  const withSubfolders = scope.subfolders && searchedAccount === scope.account
  const folderOptions = [
    ...(scope.folder.toUpperCase() === 'INBOX' ? [] : [['INBOX', t('search.folderInbox')]]),
    ...(scope.folder !== ALL ? [[scope.folder, withSubfolders ? t('search.withSubfolders', { folder: shownLabel }) : shownLabel]] : []),
    [ALL, t('search.folderAll')],
  ]
  if (!folderOptions.some(([value]) => value === searchedFolder)) {
    folderOptions.push([searchedFolder, searchedFolder])
  }

  // `in:` offers the folders of the account searched, else of every account.
  const folderAccounts =
    sources === null && !inView && choice.ok && searchedAccount !== ALL
      ? accounts.filter((account) => String(account.id) === searchedAccount).map((account) => account.id)
      : accounts.map((account) => account.id)
  const optionsId = `${id}-options`
  const problemId = `${id}-problem`
  const chips = lexed.parts.filter((part) => part.kind !== 'term' || part.term.key !== null || part.term.value !== '')
  // A quote left open hides where the line's terms end: the form waits for it to be closed.
  const locked = lexed.unterminated
  const builtIn = scope.view !== null && isRoleView(scope.view.id) ? builtInViewName(t, scope.view.id) : null
  const viewName = scope.view?.name ?? builtIn ?? t('views.allInboxes')
  const scopeName =
    scope.view !== null ? (scope.view.name ?? builtIn ?? t('views.allInboxesSubfolders')) : placeName(scope.account, scope.folder)
  const sourcesName = sources === null ? null : sourcesLabel(t, accounts, sources)
  const searchedName = inView ? scopeName : placeName(searchedAccount, searchedFolder)
  // Widening what is asked for: nothing is, with the box empty and no search shown.
  const asks = query !== undefined || line.trim() !== '' || gmailQuery.trim() !== ''
  // Under the box, or beside it when compact.
  const buttons = (
      <div className="flex flex-wrap items-center gap-2">
        {/* The folders picked under Search in say where in their own chip. */}
        {started !== null && choice.ok && sources === null && (
          <p className="min-w-0 text-xs break-words text-muted-foreground">{t('search.scope', { scope: searchedName })}</p>
        )}
        {started !== null && asks && !everywhere && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              runIn(scope.view === null && scope.account === ALL ? undefined : ALL, scope.view === null && scope.folder === ALL ? undefined : ALL)
            }}
          >
            {t('search.searchAllMail')}
          </Button>
        )}
        {started !== null && asks && !inScope && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="max-w-full"
            onClick={() => {
              runIn(undefined, undefined)
            }}
          >
            <span className="min-w-0 truncate">{t('search.backTo', { scope: scopeName })}</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          aria-controls={optionsId}
          onClick={() => {
            setExpanded((value) => !value)
          }}
        >
          {expanded ? t('search.fewerOptions') : t('search.moreOptions')}
        </Button>
        {query !== undefined && query.sources === undefined && filters && (
          <Link to="/filters/new" search={{ q: query }} className={buttonVariants({ variant: 'ghost', size: 'xs', className: 'ml-auto' })}>
            <ListFilter aria-hidden="true" />
            {t('search.createFilter')}
          </Link>
        )}
        {query !== undefined && (
          // What the list shows: the search as narrowed by the quick filters on.
          <SaveViewButton
            query={listQuery(accountId, folder, query, only) ?? query}
            // Searched with the folder's subfolders, as the list shows them: kept so.
            subfolders={scope.subfolders && scope.view === null && query.account === scope.account && query.folder === scope.folder}
            className={filters ? undefined : 'ml-auto'}
          />
        )}
        {query !== undefined && <SaveAsQuickView accountId={accountId} folder={folder} query={listQuery(accountId, folder, query, only) ?? query} />}
        {query !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              void navigate({ to: '/mail', search: (previous) => ({ account: accountId, folder, sub: previous.sub, view: previous.view, quick: previous.quick }) })
            }}
          >
            {t('search.clear')}
          </Button>
        )}
      </div>
  )
  return (
    <form role="search" aria-label={t('search.label')} onSubmit={submit}
      className={cn('flex gap-2', compact ? 'flex-wrap items-center' : 'flex-col')}
    >
      <div className={cn('flex gap-2', compact && 'min-w-48 flex-1')}>
        <SearchBox
          ref={box}
          line={line}
          onLine={setLine}
          accounts={accounts}
          folderAccounts={folderAccounts}
          label={t('search.text')}
          placeholder={t('search.placeholder')}
          invalid={problem !== null}
          describedBy={problem === null ? undefined : problemId}
          scopeTerms={sources === null}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('search.help.open')}
          aria-haspopup="dialog"
          onClick={() => {
            setHelping(true)
          }}
        >
          <CircleHelp aria-hidden="true" />
        </Button>
        <Button type="submit" variant="outline" size="icon" aria-label={t('search.submit')}>
          <Search aria-hidden="true" />
        </Button>
      </div>
      {compact && buttons}
      {problem !== null && (
        <p id={problemId} className={cn('text-xs text-destructive', compact && 'basis-full')}>
          {problem}
        </p>
      )}
      {(chips.length > 0 || sourcesName !== null) && (
        <ul aria-label={t('search.terms')} className={cn('flex flex-wrap gap-1', compact && 'basis-full')}>
          {sourcesName !== null && (
            <li className="flex max-w-full items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-xs">
              <span className="min-w-0 truncate" title={sources?.length === 1 ? undefined : sourcesName}>
                {sourcesName}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('search.removeTerm', { term: sourcesName })}
                onClick={() => {
                  setSources(null)
                }}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          )}
          {chips.map((part) => {
            const label = partLabel(part)
            return (
              <li key={part.start} className="flex max-w-full items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-xs">
                <span className="min-w-0 truncate">{label}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('search.removeTerm', { term: label })}
                  onClick={() => {
                    setLine(withoutTerm(line, part))
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {!compact && buttons}
      <div id={optionsId} hidden={!expanded} className={cn('grid grid-cols-2 gap-2', compact && 'basis-full')}>
        <div className="col-span-2 flex flex-wrap items-center gap-2">
          <span id={`${id}-in`} className="text-xs font-medium">
            {t('search.in.label')}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-describedby={`${id}-in`}
            disabled={locked}
            onClick={() => {
              setPicking(true)
            }}
          >
            {sources === null ? t('search.in.choose') : t('search.in.change')}
          </Button>
          {sourcesName !== null && <span className="min-w-0 truncate text-xs text-muted-foreground">{sourcesName}</span>}
        </div>
        <Field id={`${id}-account`} label={t('search.account')}>
          <select
            id={`${id}-account`}
            className={selectClass}
            value={inView ? IN_VIEW : searchedAccount}
            disabled={locked || sources !== null}
            onChange={(event) => {
              const { value } = event.target
              if (value === IN_VIEW) {
                chooseView()
              } else {
                set('account', scope.view === null && value === scope.account ? undefined : accountTerm(accounts, value))
              }
            }}
          >
            {scope.view !== null && <option value={IN_VIEW}>{t('search.viewAccounts', { view: viewName })}</option>}
            {!choice.ok && (
              <option value="" disabled>
                {shown.account}
              </option>
            )}
            <option value={ALL}>{t('search.accountAll')}</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.display_name}
              </option>
            ))}
          </select>
        </Field>
        <Field id={`${id}-folder`} label={t('search.folder')}>
          <select
            id={`${id}-folder`}
            className={selectClass}
            value={inView ? '' : searchedFolder}
            disabled={locked || sources !== null}
            onChange={(event) => {
              const { value } = event.target
              if (value === '') {
                chooseView()
              } else {
                set('folder', scope.view === null && value === scope.folder ? undefined : value)
              }
            }}
          >
            {/* No folder's path is empty. */}
            {scope.view !== null && <option value="">{t('search.viewFolders', { view: viewName })}</option>}
            {folderOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {grouped && <p className="col-span-2 text-xs text-muted-foreground">{t('search.grouped')}</p>}
        {TEXT_FIELDS.map((key) => (
          <Field key={key} id={`${id}-${key}`} label={t(`search.${key}`)} wide={key === 'subject'}>
            <Input
              id={`${id}-${key}`}
              value={shown[key] ?? ''}
              disabled={locked || grouped}
              onChange={(event) => {
                set(key, event.target.value)
              }}
            />
          </Field>
        ))}
        {DATE_FIELDS.map((key) => (
          <Field key={key} id={`${id}-${key}`} label={t(`search.${key}`)}>
            <Input
              id={`${id}-${key}`}
              type="date"
              value={shown[key] ?? ''}
              disabled={locked || grouped}
              onChange={(event) => {
                set(key, event.target.value)
              }}
            />
          </Field>
        ))}
        <fieldset className="col-span-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <legend className="sr-only">{t('search.flags')}</legend>
          {SEARCH_FLAG_FIELDS.map((key) => (
            <span key={key} className="flex items-center gap-2">
              <input
                id={`${id}-${key}`}
                type="checkbox"
                className="size-4 accent-primary"
                checked={shown[key] === true}
                disabled={locked || grouped}
                onChange={(event) => {
                  set(key, event.target.checked ? true : undefined)
                }}
              />
              <label htmlFor={`${id}-${key}`}>{t(`search.${key}`)}</label>
            </span>
          ))}
        </fieldset>
        <Field id={`${id}-gmail`} label={t('search.gmail_query')} hint={t('search.gmailHint')} wide>
          <Input
            id={`${id}-gmail`}
            aria-describedby={`${id}-gmail-hint`}
            value={gmailQuery}
            onChange={(event) => {
              setGmailQuery(event.target.value)
            }}
          />
        </Field>
      </div>
      {helping &&
        createPortal(
          <SearchHelpDialog
            accounts={accounts}
            onCancel={() => {
              setHelping(false)
            }}
            onInsert={(example) => {
              refocus.current = true
              setLine(appended(line, example))
            }}
          />,
          document.body,
        )}
      {/* Out of the search form: a form holds no other form. */}
      {picking &&
        createPortal(
          <SearchInDialog
            accounts={accounts}
            sources={sources}
            onCancel={() => {
              setPicking(false)
            }}
            onDone={(picked) => {
              setPicking(false)
              searchIn(picked)
            }}
          />,
          document.body,
        )}
    </form>
  )
}

function Field({
  id,
  label,
  hint,
  wide = false,
  children,
}: {
  id: string
  label: string
  hint?: string
  wide?: boolean
  children: ReactElement
}): ReactElement {
  return (
    <div className={wide ? 'col-span-2 flex flex-col gap-1' : 'flex flex-col gap-1'}>
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      {children}
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  )
}
