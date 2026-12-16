import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from '@tanstack/react-router'

import { AccountName } from '@/accounts/account-name.tsx'
import { useAccountKeywords } from '@/accounts/accounts-context.ts'
import { useAccounts } from '@/accounts/accounts-query.ts'
import { cannotKeepHandled } from '@/accounts/handled.ts'
import type { Account } from '@/api/accounts.ts'
import {
  ALL_ACCOUNTS,
  addRuleSet,
  changeRuleSet,
  removeRuleSet,
  type RuleSetAccount,
  type RuleSetFields,
  type RuleSetListed,
} from '@/api/filters.ts'
import { apiErrorMessage } from '@/api/http.ts'
import type { MutedThread } from '@/api/mail.ts'
import { AuthContext } from '@/auth/auth-context.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { usePageTitle } from '@/lib/page-title.ts'
import { useKeyName } from '@/lib/single-keys.ts'
import { isTyping } from '@/lib/typing.ts'
import { cn } from '@/lib/utils.ts'

import { placeLabel, triggerSummary } from './describe.ts'
import { findIn, searchable, searchWords, type Searchable } from './find.ts'
import { useFolders } from './folders.ts'
import { filterErrorMessage } from './messages.ts'
import { MutedThreads } from './muted-threads.tsx'
import { mutedQuery, ruleSetsKey, ruleSetsQuery } from './queries.ts'
import { ImportFiltersDialog } from './import-filters.tsx'
import { RuleSetForm } from './rule-set-form.tsx'
import { TurnedOffNotice } from './turned-off.tsx'
import { Suggestions } from './suggestions.tsx'
import { FILTERS_NS } from './i18n.ts'

const NOTHING_MUTED: MutedThread[] = []
const NO_ACCOUNTS: Account[] = []

/** The rule sets found, by id, each with the filters that hold words of the search; `null` while nothing is searched. */
type Found = ReadonlyMap<number, string[]> | null

/** The id of the heading of `owner`'s section, which the jump links go to. */
const sectionHeading = (owner: RuleSetAccount): string =>
  owner === ALL_ACCOUNTS ? 'all-accounts-rule-sets' : `account-${String(owner)}-rule-sets`

/**
 * The signed-in user's rule sets, account by account, then those for all accounts; each opens in
 * its own editor. Where the instance runs the mail client too, each account's muted conversations
 * follow its rule sets. A search over them all keeps the rule sets it finds (`find.ts`); with
 * several accounts, links jump to each one's section.
 */
export function FiltersScreen(): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  // Cached, so the preload can fetch them before the screen is first opened; read again on each
  // opening all the same, the cached lists shown meanwhile.
  const accounts = useAccounts('always')
  const retry = (): void => void accounts.refetch()
  const mail = useContext(AuthContext)?.features.has('mail') === true
  const muted = useQuery({ ...mutedQuery, enabled: mail, refetchOnMount: 'always' })
  const reloadMuted = (): void => void muted.refetch()
  const [query, setQuery] = useState('')
  const [listed, setListed] = useState<ReadonlyMap<RuleSetAccount, RuleSetListed[]>>(new Map())
  const onListed = useCallback((owner: RuleSetAccount, ruleSets: RuleSetListed[]) => {
    setListed((before) => new Map(before).set(owner, ruleSets))
  }, [])
  const accountList = accounts.data ?? NO_ACCOUNTS
  const words = searchWords(query)
  const searchables = useMemo(() => searchableRuleSets(listed, accountList, t), [listed, accountList, t])
  const found = words.length === 0 ? null : findRuleSets(searchables, words)
  const owners: RuleSetAccount[] = accountList.length === 0 ? [] : [...accountList.map((account) => account.id), ALL_ACCOUNTS]

  usePageTitle(t('filters.title'))

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('filters.title')}</h1>
        <p className="max-w-[65ch] text-sm text-muted-foreground">{t('filters.intro')}</p>
      </header>
      {accounts.isPending && (
        <p role="status" className="text-muted-foreground">
          {t('accounts.loading')}
        </p>
      )}
      {/* Also when a list is cached: shown still, but no longer up to date. */}
      {accounts.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{apiErrorMessage(accounts.error, t('accounts.loadFailed'))}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {accounts.data?.length === 0 && (
        <p className="text-muted-foreground">
          {t('filters.noAccounts')}{' '}
          <Link to="/settings/accounts" className="text-foreground underline underline-offset-4">
            {t('filters.goToAccounts')}
          </Link>
        </p>
      )}
      {muted.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{apiErrorMessage(muted.error, t('filters.muted.loadFailed'))}</p>
          <Button variant="outline" size="sm" onClick={reloadMuted}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {/* Above the rule sets, while nothing is searched: what the user's triage proposes. */}
      {accountList.length > 0 && found === null && <Suggestions accounts={accountList} />}
      {owners.length > 0 && (
        <FindRuleSets query={query} found={found} onChange={setQuery} />
      )}
      {accountList.length > 1 && (
        <JumpLinks owners={owners} accounts={accountList} listed={listed} found={found} />
      )}
      {accountList.map((account) => (
        <AccountRuleSets
          key={account.id}
          account={account}
          muted={muted.data?.filter((thread) => thread.account_id === account.id) ?? NOTHING_MUTED}
          onUnmuted={reloadMuted}
          found={found}
          hidden={noneFound(found, listed.get(account.id))}
          onListed={onListed}
        />
      ))}
      {accountList.length > 0 && (
        <AllAccountsRuleSets
          accounts={accountList}
          found={found}
          hidden={noneFound(found, listed.get(ALL_ACCOUNTS))}
          onListed={onListed}
        />
      )}
    </main>
  )
}

/** What a search reads of each rule set of `listed`, by id. */
function searchableRuleSets(
  listed: ReadonlyMap<RuleSetAccount, RuleSetListed[]>,
  accounts: readonly Account[],
  t: TFunction,
): Map<number, Searchable> {
  const accountName = (id: number): string | undefined => accounts.find((account) => account.id === id)?.display_name
  const searchables = new Map<number, Searchable>()
  for (const [owner, ruleSets] of listed) {
    const where = owner === ALL_ACCOUNTS ? t('filters.allAccounts.title') : (accountName(owner) ?? '')
    for (const ruleSet of ruleSets) {
      searchables.set(ruleSet.id, searchable(t, ruleSet, where, accountName))
    }
  }
  return searchables
}

/** The rule sets that every one of `words` finds, by id, with the filters holding them. */
function findRuleSets(searchables: ReadonlyMap<number, Searchable>, words: readonly string[]): Map<number, string[]> {
  const found = new Map<number, string[]>()
  for (const [id, text] of searchables) {
    const match = findIn(words, text)
    if (match !== null) {
      found.set(id, match.filters)
    }
  }
  return found
}

/** Whether `owner`'s section has nothing a search found, once its rule sets are known. */
function noneFound(found: Found, ruleSets: RuleSetListed[] | undefined): boolean {
  return found !== null && ruleSets !== undefined && !ruleSets.some((ruleSet) => found.has(ruleSet.id))
}

/**
 * The search of the rule sets: every word typed must occur in a rule set's name, account, folder,
 * trigger or filters, case and accents aside; how many it finds is said politely, none shown.
 * `/` elsewhere on the page goes to it, Escape clears it.
 */
function FindRuleSets({
  query,
  found,
  onChange,
}: {
  query: string
  found: Found
  onChange: (query: string) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const input = useRef<HTMLInputElement>(null)
  const statusId = useId()
  const key = useKeyName()('/')

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== key || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isTyping(event.target)) {
        return
      }
      event.preventDefault()
      input.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [key])

  return (
    <div role="search" className="flex flex-col gap-2">
      <Input
        ref={input}
        type="search"
        aria-label={t('filters.find.label')}
        aria-keyshortcuts={key}
        aria-describedby={statusId}
        placeholder={t('filters.find.placeholder')}
        autoComplete="off"
        spellCheck={false}
        value={query}
        className="max-md:h-11"
        onChange={(event) => {
          onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          // An input method's Escape is its own.
          // eslint-disable-next-line @typescript-eslint/no-deprecated
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            return
          }
          if (event.key === 'Escape' && query !== '') {
            event.preventDefault()
            event.stopPropagation()
            onChange('')
          }
        }}
      />
      <p
        id={statusId}
        // Not a status role: the page's own statuses stay the only ones.
        aria-live="polite"
        className={cn('text-sm text-muted-foreground', (found === null || found.size > 0) && 'sr-only')}
      >
        {found === null ? '' : found.size === 0 ? t('filters.find.none', { query: query.trim() }) : t('filters.find.count', { count: found.size })}
      </p>
    </div>
  )
}

/** Links to each section's heading, with how many rule sets it holds (or the search found there). */
function JumpLinks({
  owners,
  accounts,
  listed,
  found,
}: {
  owners: readonly RuleSetAccount[]
  accounts: readonly Account[]
  listed: ReadonlyMap<RuleSetAccount, RuleSetListed[]>
  found: Found
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  return (
    <nav aria-label={t('filters.find.jump')}>
      <ul className="flex flex-wrap gap-2">
        {owners.map((owner) => {
          const ruleSets = listed.get(owner)
          if (noneFound(found, ruleSets)) {
            return null
          }
          const name =
            owner === ALL_ACCOUNTS
              ? t('filters.allAccounts.title')
              : (accounts.find((account) => account.id === owner)?.display_name ?? '')
          const count = ruleSets === undefined ? undefined : found === null ? ruleSets.length : ruleSets.filter((ruleSet) => found.has(ruleSet.id)).length
          return (
            <li key={owner}>
              <a
                href={`#${sectionHeading(owner)}`}
                aria-label={count === undefined ? undefined : t('filters.find.jumpTo', { name, count })}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm hover:bg-accent md:min-h-8"
                onClick={(event) => {
                  event.preventDefault()
                  // Focus scrolls it into view, and the keys go on from there.
                  document.getElementById(sectionHeading(owner))?.focus()
                }}
              >
                {name}
                {count !== undefined && <span className="text-muted-foreground tabular-nums">{count}</span>}
              </a>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

function AccountRuleSets({
  account,
  muted,
  onUnmuted,
  found,
  hidden,
  onListed,
}: {
  account: Account
  muted: MutedThread[]
  onUnmuted: () => void
  found: Found
  /** Nothing in it was found. */
  hidden: boolean
  onListed: (owner: RuleSetAccount, ruleSets: RuleSetListed[]) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const headingId = sectionHeading(account.id)
  const keywordsOf = useAccountKeywords()
  const addTrigger = useRef<HTMLButtonElement>(null)
  return (
    <section aria-labelledby={headingId} hidden={hidden} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} tabIndex={-1} className="flex min-w-0 scroll-mt-20 text-lg font-medium outline-none">
          <AccountName account={account} />
        </h2>
        <p className="text-sm text-muted-foreground">
          {account.run_filters === true ? t('filters.runFiltersOn') : t('filters.runFiltersOff')}{' '}
          {account.run_filters !== true && (
            <Link to="/settings/accounts" className="text-foreground underline underline-offset-4">
              {t('filters.goToAccounts')}
            </Link>
          )}
        </p>
      </div>
      <RuleSets
        owner={account.id}
        listLabel={t('filters.ruleSetsOf', { account: account.display_name })}
        addLabel={t('filters.ruleSet.addTo', { account: account.display_name })}
        handledUnsupported={cannotKeepHandled(account, keywordsOf(account.id))}
        addTrigger={addTrigger}
        found={found}
        onListed={onListed}
      />
      {muted.length > 0 && found === null && (
        <MutedThreads
          account={account}
          threads={muted}
          onChanged={() => {
            onUnmuted()
            // The row goes, the whole list with the last one: focus stays in this account's section.
            requestAnimationFrame(() => addTrigger.current?.focus())
          }}
        />
      )}
    </section>
  )
}

/** The rule sets for all accounts, which run on INBOX of each account whose Run filters is on. */
function AllAccountsRuleSets({
  accounts,
  found,
  hidden,
  onListed,
}: {
  accounts: Account[]
  found: Found
  /** Nothing in it was found. */
  hidden: boolean
  onListed: (owner: RuleSetAccount, ruleSets: RuleSetListed[]) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const running = accounts.some((account) => account.run_filters === true)
  return (
    <section aria-labelledby={sectionHeading(ALL_ACCOUNTS)} hidden={hidden} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={sectionHeading(ALL_ACCOUNTS)} tabIndex={-1} className="scroll-mt-20 text-lg font-medium outline-none">
          {t('filters.allAccounts.title')}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          {running ? t('filters.allAccounts.intro') : t('filters.allAccounts.noneRunning')}{' '}
          {!running && (
            <Link to="/settings/accounts" className="text-foreground underline underline-offset-4">
              {t('filters.goToAccounts')}
            </Link>
          )}
        </p>
      </div>
      <RuleSets
        owner={ALL_ACCOUNTS}
        listLabel={t('filters.allAccounts.list')}
        addLabel={t('filters.allAccounts.add')}
        found={found}
        onListed={onListed}
      />
    </section>
  )
}

/** The rule sets of `owner`, each a row, and the form to add one, whose button is `addTrigger`. */
function RuleSets({
  owner,
  listLabel,
  addLabel,
  handledUnsupported,
  addTrigger: given,
  found,
  onListed,
}: {
  owner: RuleSetAccount
  listLabel: string
  addLabel: string
  handledUnsupported?: boolean
  addTrigger?: RefObject<HTMLButtonElement | null>
  found: Found
  onListed: (owner: RuleSetAccount, ruleSets: RuleSetListed[]) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useQuery({ ...ruleSetsQuery(owner), refetchOnMount: 'always' })
  const listedHere = query.data
  const reload = (): void => void query.refetch()
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const accountName = useAccounts().data?.find((account) => account.id === owner)?.display_name ?? ''
  const own = useRef<HTMLButtonElement>(null)
  const addTrigger = given ?? own
  useEffect(() => {
    if (listedHere !== undefined) {
      onListed(owner, listedHere)
    }
  }, [listedHere, owner, onListed])
  const shown = listedHere?.filter((ruleSet) => found?.has(ruleSet.id) ?? true) ?? []
  // The switch shows the cached list, so a change is written into it.
  const changed = (ruleSet: RuleSetListed): void => {
    queryClient.setQueryData<RuleSetListed[]>(ruleSetsKey(owner), (before) =>
      before?.map((kept) => (kept.id === ruleSet.id ? ruleSet : kept)),
    )
  }

  return (
    <>
      {query.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('filters.loading')}
        </p>
      )}
      {query.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm">
            {filterErrorMessage(t, query.error, t('filters.loadFailed'))}
          </p>
          <Button variant="outline" size="sm" onClick={reload}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {listedHere?.length === 0 && !adding && (
        <p className="text-sm text-muted-foreground">{t('filters.noRuleSets')}</p>
      )}
      {shown.length > 0 && (
        <ul aria-label={listLabel} className="flex flex-col divide-y rounded-lg border">
          {shown.map((ruleSet) => (
            <RuleSetRow
              key={ruleSet.id}
              ruleSet={ruleSet}
              foundIn={found?.get(ruleSet.id) ?? []}
              onChanged={changed}
              onRemoved={() => {
                // Gone at once, the cached list shown meanwhile left without it.
                queryClient.setQueryData<RuleSetListed[]>(ruleSetsKey(owner), (before) =>
                  before?.filter((kept) => kept.id !== ruleSet.id),
                )
                reload()
                // The row goes: focus stays in these rule sets.
                requestAnimationFrame(() => addTrigger.current?.focus())
              }}
            />
          ))}
        </ul>
      )}
      {adding ? (
        <NewRuleSetForm
          owner={owner}
          handledUnsupported={handledUnsupported}
          save={async (fields) => {
            const created = await addRuleSet(owner, fields)
            await navigate({ to: '/filters/$ruleSetId', params: { ruleSetId: String(created.id) } })
          }}
          onCancel={() => {
            setAdding(false)
            requestAnimationFrame(() => addTrigger.current?.focus())
          }}
        />
      ) : found === null && (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={addTrigger}
            variant="outline"
            aria-label={addLabel}
            onClick={() => {
              setAdding(true)
            }}
          >
            {t('filters.ruleSet.add')}
          </Button>
          {owner !== ALL_ACCOUNTS && (
            <Button
              variant="ghost"
              aria-label={t('filters.import.buttonLabel', { account: accountName })}
              onClick={() => {
                setImporting(true)
              }}
            >
              {t('filters.import.button')}
            </Button>
          )}
        </div>
      )}
      {importing && owner !== ALL_ACCOUNTS && (
        <ImportFiltersDialog
          accountId={owner}
          accountName={accountName}
          onImported={(created) => {
            reload()
            void navigate({ to: '/filters/$ruleSetId', params: { ruleSetId: String(created.id) } })
          }}
          onCancel={() => {
            setImporting(false)
          }}
        />
      )}
    </>
  )
}

/** The rule set form for a new rule set, with the account's folders to pick from (INBOX for all accounts). */
function NewRuleSetForm({
  owner,
  handledUnsupported,
  save,
  onCancel,
}: {
  owner: RuleSetAccount
  handledUnsupported: boolean | undefined
  save: (fields: RuleSetFields) => Promise<unknown>
  onCancel: () => void
}): ReactElement {
  return <RuleSetForm folders={useFolders(owner)} handledUnsupported={handledUnsupported} save={save} onCancel={onCancel} />
}

function RuleSetRow({
  ruleSet,
  foundIn,
  onChanged,
  onRemoved,
}: {
  ruleSet: RuleSetListed
  /** The filters holding words of the search, where its name and settings do not hold them all. */
  foundIn: string[]
  onChanged: (ruleSet: RuleSetListed) => void
  onRemoved: () => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const { enabled } = ruleSet
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const removeTrigger = useRef<HTMLButtonElement>(null)

  async function toggle(next: boolean): Promise<void> {
    if (pending) {
      return
    }
    setPending(true)
    setError(null)
    try {
      const answer = await changeRuleSet(ruleSet.id, { enabled: next })
      onChanged({ ...ruleSet, enabled: answer.enabled, disabled_reason: answer.disabled_reason })
    } catch (failure) {
      setError(filterErrorMessage(t, failure, t('filters.actionFailed')))
    } finally {
      setPending(false)
    }
  }

  async function remove(): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await removeRuleSet(ruleSet.id)
      onRemoved()
    } catch (failure) {
      setError(filterErrorMessage(t, failure, t('filters.actionFailed')))
      setPending(false)
    }
  }

  return (
    <li className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-col">
          <Link
            to="/filters/$ruleSetId"
            params={{ ruleSetId: String(ruleSet.id) }}
            className="font-medium underline-offset-4 hover:underline"
          >
            {ruleSet.name}
          </Link>
          <span className="text-sm text-muted-foreground">
            {[
              placeLabel(t, ruleSet),
              triggerSummary(t, ruleSet),
              ...(ruleSet.marker === 'none' ? [] : [t(`filters.ruleSet.markerShort.${ruleSet.marker}`)]),
            ].join(' · ')}
          </span>
          <TurnedOffNotice ruleSet={ruleSet} />
          {foundIn.length > 0 && (
            <span className="text-sm text-muted-foreground">{t('filters.find.inFilters', { names: foundIn.join(', ') })}</span>
          )}
        </div>
        <span className="ml-auto flex items-center gap-3">
          <Switch
            checked={enabled}
            // Not `disabled`: that would take focus from the switch just pressed.
            aria-disabled={pending}
            className="aria-disabled:opacity-50"
            aria-label={t('filters.ruleSet.enable', { name: ruleSet.name })}
            onCheckedChange={(next) => void toggle(next)}
          />
          {!confirming && (
            <Button
              ref={removeTrigger}
              variant="outline"
              size="sm"
              className="pointer-coarse:min-h-11"
              aria-label={t('filters.ruleSet.remove', { name: ruleSet.name })}
              onClick={() => {
                setConfirming(true)
                setError(null)
              }}
            >
              {t('filters.remove')}
            </Button>
          )}
        </span>
      </div>
      {confirming && (
        <ConfirmRemoval
          question={t('filters.ruleSet.confirmRemoval', { name: ruleSet.name })}
          confirmLabel={t('filters.confirmRemove')}
          cancelLabel={t('filters.cancel')}
          pending={pending}
          onConfirm={() => void remove()}
          onCancel={() => {
            setConfirming(false)
            requestAnimationFrame(() => removeTrigger.current?.focus())
          }}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}
