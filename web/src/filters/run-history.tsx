import type { TFunction } from 'i18next'
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'

import { AccountName } from '@/accounts/account-name.tsx'
import type { Account } from '@/api/accounts.ts'
import { listRuns, type Filter, type Run } from '@/api/filters.ts'
import { useTimeZone } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useLoad } from '@/lib/use-load.ts'

import { folderLabel } from './describe.ts'
import { filterErrorMessage, runErrorMessage } from './messages.ts'
import { RunReportView } from './run-report.tsx'
import type { Vocabulary } from './vocabulary.ts'
import { FILTERS_NS } from './i18n.ts'

function runStatus(t: TFunction, run: Run): string {
  if (run.started_at === null) {
    return t('filters.history.queued')
  }
  if (run.finished_at === null) {
    return t('filters.history.running')
  }
  if (run.error !== null) {
    return t('filters.history.failed')
  }
  const matched = (run.result?.filters ?? []).reduce(
    (total, entry) => total + (entry.matched_total ?? entry.matched.length),
    0,
  )
  return t('filters.report.matched', { count: matched })
}

/** What started a run, for people. */
function runCause(t: TFunction, run: Run): string {
  if (run.dry_run) {
    return run.cause === 'agent' ? t('filters.history.dryRunAgent') : t('filters.history.dryRun')
  }
  switch (run.cause) {
    case 'rule_set':
      return run.woken_by_rule_set === null
        ? t('filters.history.causes.ruleSetGone', { depth: run.depth })
        : t('filters.history.causes.ruleSet', { name: run.woken_by_rule_set.name, depth: run.depth })
    case 'arrival':
    case 'mark':
    case 'schedule':
    case 'user':
    case 'agent':
      return t(`filters.history.causes.${run.cause}`)
    default:
      return t(`filters.history.triggers.${run.trigger}`, { defaultValue: run.trigger })
  }
}

/** How often the history reloads while a run is queued or running, in milliseconds. */
const POLL_MS = 2000

/**
 * A rule set's runs, newest first; each opens to its report, and names the account it ran on when
 * `accounts` are given (a rule set for all accounts). `version` changing reloads it, and it follows
 * queued and running runs until they finish.
 */
export function RunHistory({
  ruleSetId,
  accounts,
  filters,
  vocabulary,
  version,
  onRefresh,
}: {
  ruleSetId: number
  accounts?: Account[]
  filters: Filter[]
  vocabulary: Vocabulary
  version: number
  onRefresh: () => void
}): ReactElement {
  const { t, i18n } = useTranslation(FILTERS_NS)
  const timeZone = useTimeZone()
  const [poll, setPoll] = useState(0)
  const load = useCallback((signal: AbortSignal) => listRuns(ruleSetId, signal), [ruleSetId])
  const { state } = useLoad(
    load,
    (error) => filterErrorMessage(t, error, t('filters.history.loadFailed')),
    `${String(version)}-${String(poll)}`,
  )
  const pending = state.kind === 'loaded' && state.value.some((run) => run.finished_at === null)
  const accountOf = (run: Run): Pick<Account, 'display_name' | 'colour'> =>
    accounts?.find((account) => account.id === run.account_id) ?? {
      display_name: t('accounts.unknown', { ns: 'common' }),
      colour: null,
    }

  useEffect(() => {
    if (!pending) {
      return
    }
    const timer = setTimeout(() => {
      setPoll((n) => n + 1)
    }, POLL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [pending, state])

  return (
    <section aria-labelledby="run-history-title" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="run-history-title" className="text-lg font-medium">
          {t('filters.history.title')}
        </h2>
        <Button variant="ghost" size="sm" onClick={onRefresh}>
          {t('filters.history.refresh')}
        </Button>
      </div>
      {state.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('filters.history.loading')}
        </p>
      )}
      {state.kind === 'failed' && (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      )}
      {state.kind === 'loaded' && state.value.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('filters.history.none')}</p>
      )}
      {state.kind === 'loaded' && state.value.length > 0 && (
        <ol aria-label={t('filters.history.title')} className="flex flex-col divide-y rounded-lg border">
          {state.value.map((run) => (
            <li key={run.id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
                  />
                  <span className="font-medium tabular-nums">
                    {formatDateTime(i18n.language, run.started_at ?? run.created_at, timeZone)}
                  </span>
                  <span className="text-muted-foreground">{runCause(t, run)}</span>
                  {run.chain_stopped && <span className="text-muted-foreground">{t('filters.history.chainStopped')}</span>}
                  {run.folder !== null && <span className="text-muted-foreground">{folderLabel(run.folder)}</span>}
                  {accounts !== undefined && (
                    <AccountName account={accountOf(run)} className="text-muted-foreground" />
                  )}
                  <span className={`ml-auto ${run.error === null ? '' : 'text-destructive'}`}>{runStatus(t, run)}</span>
                </summary>
                <div className="flex flex-col gap-3 px-3 pb-3">
                  {run.result === null ? (
                    run.error !== null && (
                      <p className="text-sm text-destructive">
                        {t('filters.report.error', { message: runErrorMessage(t, run.error) })}
                      </p>
                    )
                  ) : (
                    // The report carries the error of a run stopped part-way.
                    <RunReportView report={run.result} filters={filters} vocabulary={vocabulary} level={3} />
                  )}
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
