import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'

import { AccountDot } from '@/accounts/account-name.tsx'
import { AccountsContext, useAccountKeywords } from '@/accounts/accounts-context.ts'
import { cannotKeepHandled } from '@/accounts/handled.ts'
import { listAccounts, type Account } from '@/api/accounts.ts'
import {
  ALL_ACCOUNTS,
  changeRuleSet,
  getFilterSchema,
  getRuleSet,
  removeRuleSet,
  type Filter,
  type RuleSet,
  type RuleSetListed,
  type RuleSetWithFilters,
} from '@/api/filters.ts'
import { ApiRequestError } from '@/api/http.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { usePageTitle } from '@/lib/page-title.ts'
import { useLoad } from '@/lib/use-load.ts'

import { isInbox, placeLabel, triggerSummary } from './describe.ts'
import { FilterList } from './filter-list.tsx'
import { useFolders, type FoldersState } from './folders.ts'
import { filterErrorMessage } from './messages.ts'
import { TurnedOffNotice } from './turned-off.tsx'
import { RuleSetForm } from './rule-set-form.tsx'
import { RuleSetSiblings } from './rule-set-siblings.tsx'
import { RunHistory } from './run-history.tsx'
import { loadSiblings } from './siblings.ts'
import { RunPanel } from './run-panel.tsx'
import { readsAge } from './spec.ts'
import { readVocabulary, VocabularyError, type Vocabulary } from './vocabulary.ts'
import { useRuleSetsChanged } from './queries.ts'
import { FILTERS_NS } from './i18n.ts'

interface Loaded {
  ruleSet: RuleSetWithFilters
  /** Its account; `undefined` for a rule set for all accounts, or when the account is gone. */
  account: Account | undefined
  /** The user's accounts. */
  accounts: Account[]
  vocabulary: Vocabulary
  /** What its siblings are among (`loadSiblings`); `null` when they could not be read. */
  siblings: RuleSetListed[] | null
}

/** The rule set screen of `/filters/$ruleSetId`; an id that is no id is a rule set not found. */
export function RuleSetRoute(): ReactElement {
  const { ruleSetId } = useParams({ from: '/filters/$ruleSetId' })
  const id = /^[1-9]\d*$/.test(ruleSetId) ? Number(ruleSetId) : null
  return <RuleSetScreen key={ruleSetId} ruleSetId={id !== null && Number.isSafeInteger(id) ? id : null} />
}

/** One rule set: its settings, its ordered filters, dry run, Run now and run history. */
export function RuleSetScreen({ ruleSetId }: { ruleSetId: number | null }): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const load = useCallback(
    async (signal: AbortSignal): Promise<Loaded | null> => {
      if (ruleSetId === null) {
        return null
      }
      const [ruleSet, accounts, schema] = await Promise.all([
        getRuleSet(ruleSetId, signal).catch((error: unknown) => {
          if (error instanceof ApiRequestError && error.status === 404) {
            return null
          }
          throw error
        }),
        listAccounts(signal),
        getFilterSchema(signal),
      ])
      if (ruleSet === null) {
        return null
      }
      const account = accounts.find((candidate) => candidate.id === ruleSet.account_id)
      const siblings = await loadSiblings(ruleSet, signal)
      return { ruleSet, account, accounts, vocabulary: readVocabulary(schema), siblings }
    },
    [ruleSetId],
  )
  const { state, retry } = useLoad(load, (error) =>
    error instanceof VocabularyError
      ? t('filters.schemaFailed')
      : filterErrorMessage(t, error, t('filters.ruleSet.loadFailed')),
  )

  // Once loaded, the editor names it.
  usePageTitle(state.kind === 'loaded' && state.value !== null ? null : t('filters.title'))

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 p-6">
      <Link
        to="/filters"
        className="inline-flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('filters.backToList')}
      </Link>
      {state.kind === 'loading' && (
        <p role="status" className="text-muted-foreground">
          {t('filters.ruleSet.loading')}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{state.message}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {state.kind === 'loaded' && state.value === null && <p role="alert">{t('filters.ruleSet.notFound')}</p>}
      {state.kind === 'loaded' && state.value !== null && (
        <RuleSetEditor key={state.value.ruleSet.id} {...state.value} />
      )}
    </main>
  )
}

function RuleSetEditor({ ruleSet: initial, account, accounts, vocabulary, siblings }: Loaded): ReactElement {
  const { filters: initialFilters, ...initialSettings } = initial
  const { t } = useTranslation(FILTERS_NS)
  const [ruleSet, setRuleSet] = useState<RuleSet>(initialSettings)
  usePageTitle(ruleSet.name, t('filters.title'))
  const [filters, setFilters] = useState<Filter[]>(initialFilters)
  const [historyVersion, setHistoryVersion] = useState(0)
  const folders = useFolders(ruleSet.account_id)
  const keywordsOf = useAccountKeywords()
  const refreshHistory = useCallback(() => {
    setHistoryVersion((value) => value + 1)
  }, [])
  // Turned on as Automatic, or switched to it, the server queues a run: the history shows it.
  const settingsChanged = useCallback(
    (changed: RuleSet) => {
      setRuleSet(changed)
      refreshHistory()
    },
    [refreshHistory],
  )
  const missesMarks = useMissesMarks(ruleSet, filters, initial.automatic_misses_marks)
  const ruleSetsChanged = useRuleSetsChanged()
  // What the Filters screen and the palette cached of it is stale once it changes here.
  useEffect(() => {
    ruleSetsChanged()
  }, [ruleSet, filters, ruleSetsChanged])

  return (
    <AccountsContext value={accounts}>
      <RuleSetHeader
        ruleSet={ruleSet}
        account={account}
        folders={folders}
        missesMarks={missesMarks}
        onChanged={settingsChanged}
      />
      <RuleSetSiblings ruleSet={ruleSet} listed={siblings} />
      {ruleSet.trigger === 'scheduled' &&
        !ruleSet.schedule_kept &&
        filters.length > 0 &&
        !missesMarks &&
        !filters.some((filter) => readsAge(filter.spec)) && <AutomaticOffer ruleSet={ruleSet} onChanged={settingsChanged} />}
      <FilterList
        ruleSet={ruleSet}
        filters={filters}
        vocabulary={vocabulary}
        folders={folders}
        handledUnsupported={account !== undefined && cannotKeepHandled(account, keywordsOf(account.id))}
        setFilters={setFilters}
      />
      <RunPanel
        ruleSet={ruleSet}
        account={account}
        accounts={accounts}
        filters={filters}
        vocabulary={vocabulary}
        onRan={refreshHistory}
      />
      <RunHistory
        ruleSetId={ruleSet.id}
        accounts={ruleSet.account_id === ALL_ACCOUNTS ? accounts : undefined}
        filters={filters}
        vocabulary={vocabulary}
        version={historyVersion}
        onRefresh={refreshHistory}
      />
    </AccountsContext>
  )
}

/**
 * The server's `automatic_misses_marks` for the rule set as it stands: asked again once its
 * settings or filters changed since the server last said.
 */
function useMissesMarks(ruleSet: RuleSet, filters: Filter[], initial: boolean): boolean {
  const basis = JSON.stringify([ruleSet.account_id, ruleSet.folder, ruleSet.sources, ruleSet.marker, filters.map((f) => f.spec)])
  const [known, setKnown] = useState({ basis, value: initial })
  useEffect(() => {
    if (known.basis === basis) {
      return
    }
    const controller = new AbortController()
    getRuleSet(ruleSet.id, controller.signal).then(
      (fresh) => {
        setKnown({ basis, value: fresh.automatic_misses_marks })
      },
      () => {
        // Kept as last said: the offer stays as it was.
      },
    )
    return () => {
      controller.abort()
    }
  }, [ruleSet.id, basis, known.basis])
  return known.value
}

/**
 * Offered on a scheduled rule set none of whose filters reads a message's age, and where
 * Automatic sees every change it reads (`automatic_misses_marks`): such a rule set needs no
 * schedule. Switched only on the button; the server then runs it once, for the mail already there.
 * *Keep the schedule* declines it for good (`schedule_kept`).
 */
function AutomaticOffer({
  ruleSet,
  onChanged,
}: {
  ruleSet: RuleSet
  onChanged: (ruleSet: RuleSet) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function apply(fields: { trigger: 'automatic' } | { schedule_kept: true }): Promise<void> {
    setPending(true)
    setError(null)
    try {
      onChanged(await changeRuleSet(ruleSet.id, fields))
    } catch (failure) {
      setError(filterErrorMessage(t, failure, t('filters.actionFailed')))
      setPending(false)
    }
  }

  return (
    <section
      aria-label={t('filters.scheduleOffer.switch')}
      className="flex flex-col items-start gap-3 rounded-lg border bg-muted/30 p-4 text-sm"
    >
      <p>{t('filters.scheduleOffer.text')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void apply({ trigger: 'automatic' })}>
          {t('filters.scheduleOffer.switch')}
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => void apply({ schedule_kept: true })}>
          {t('filters.scheduleOffer.keep')}
        </Button>
      </div>
      {error !== null && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

function RuleSetHeader({
  ruleSet,
  account,
  folders,
  missesMarks,
  onChanged,
}: {
  ruleSet: RuleSet
  /** `undefined` for all accounts, or when the account is gone: then a removed account, never its id. */
  account: Account | undefined
  folders: FoldersState
  /** Automatic misses the marks other apps set that it reads (`automatic_misses_marks`). */
  missesMarks: boolean
  onChanged: (ruleSet: RuleSet) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const navigate = useNavigate()
  const [mode, setMode] = useState<'idle' | 'editing' | 'confirming-removal'>('idle')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const editTrigger = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const allAccounts = ruleSet.account_id === ALL_ACCOUNTS
  const keywordsOf = useAccountKeywords()
  const ruleSetsChanged = useRuleSetsChanged()

  // The page just opened (from the list, a sibling): focus on its title, not left on the link now gone.
  useEffect(() => {
    title.current?.focus()
  }, [])

  const notInbox =
    ruleSet.sources === null ? !isInbox(ruleSet.folder) : ruleSet.sources.some((source) => !isInbox(source.folder))

  function backToIdle(): void {
    setMode('idle')
    requestAnimationFrame(() => editTrigger.current?.focus())
  }

  async function remove(): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await removeRuleSet(ruleSet.id)
      ruleSetsChanged()
      await navigate({ to: '/filters' })
    } catch (failure) {
      setError(filterErrorMessage(t, failure, t('filters.actionFailed')))
      setPending(false)
    }
  }

  if (mode === 'editing') {
    return (
      <RuleSetForm
        folders={folders}
        handledUnsupported={account !== undefined && cannotKeepHandled(account, keywordsOf(account.id))}
        ruleSet={ruleSet}
        missesMarks={missesMarks}
        save={async (fields) => {
          onChanged(await changeRuleSet(ruleSet.id, fields))
          backToIdle()
        }}
        onCancel={backToIdle}
      />
    )
  }
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 ref={title} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">
            {ruleSet.name}
          </h1>
          <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
            {!allAccounts && <AccountDot colour={account?.colour ?? null} />}
            {[
              allAccounts
                ? t('filters.allAccounts.title')
                : (account?.display_name ?? t('accounts.unknown', { ns: 'common' })),
              placeLabel(t, ruleSet),
              triggerSummary(t, ruleSet),
              ...(ruleSet.marker === 'none' ? [] : [t(`filters.ruleSet.markerShort.${ruleSet.marker}`)]),
              ruleSet.enabled ? t('filters.ruleSet.isEnabled') : t('filters.ruleSet.isDisabled'),
            ].join(' · ')}
          </p>
          <TurnedOffNotice ruleSet={ruleSet} />
          {ruleSet.trigger === 'automatic' && (
            <p className="text-sm text-muted-foreground">
              {t('filters.triggerHints.automatic')}
              {notInbox && ` ${t('filters.triggerHints.notInbox')}`}
              {notInbox && missesMarks && ` ${t('filters.triggerHints.marksMissed')}`}
            </p>
          )}
        </div>
        {mode === 'idle' && (
          <span className="ml-auto flex gap-2">
            <Button
              ref={editTrigger}
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null)
                setMode('editing')
              }}
            >
              {t('filters.ruleSet.editSettings')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null)
                setMode('confirming-removal')
              }}
            >
              {t('filters.ruleSet.removeThis')}
            </Button>
          </span>
        )}
      </div>
      {mode === 'confirming-removal' && (
        <ConfirmRemoval
          question={t('filters.ruleSet.confirmRemoval', { name: ruleSet.name })}
          confirmLabel={t('filters.confirmRemove')}
          cancelLabel={t('filters.cancel')}
          pending={pending}
          onConfirm={() => void remove()}
          onCancel={backToIdle}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </header>
  )
}
