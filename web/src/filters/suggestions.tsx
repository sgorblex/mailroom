import { useRef, useState, type ReactElement } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'

import type { Account } from '@/api/accounts.ts'
import { acceptSuggestion, dismissSuggestion, type Suggestion } from '@/api/suggestions.ts'
import { useTimeZone } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatDay } from '@/lib/format.ts'

import { filterErrorMessage } from './messages.ts'
import { suggestionsQuery, useRuleSetsChanged, useSuggestionsChanged } from './queries.ts'
import { folderName, keysLabel, suggestionGrounds, suggestionQuestion } from './suggestion-words.ts'
import { FILTERS_NS } from './i18n.ts'

const HEADING_ID = 'filter-suggestions'

/**
 * The Filters page's *Suggestions*: the filters proposed from the user's own triage, each said in
 * words with the messages it rests on, to accept or dismiss. Nothing shows while there are none.
 */
export function Suggestions({ accounts }: { accounts: readonly Account[] }): ReactElement | null {
  const { t } = useTranslation(FILTERS_NS)
  const query = useQuery({ ...suggestionsQuery, refetchOnMount: 'always' })
  const heading = useRef<HTMLHeadingElement>(null)
  const [notice, setNotice] = useState('')
  const suggestions = query.data ?? []
  if (suggestions.length === 0 && notice === '') {
    return null
  }
  return (
    <section aria-labelledby={HEADING_ID} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={HEADING_ID} ref={heading} tabIndex={-1} className="scroll-mt-20 text-lg font-medium outline-none">
          {t('filters.suggestions.title')}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground">{t('filters.suggestions.intro')}</p>
      </div>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {notice}
      </p>
      {suggestions.length > 0 && (
        <ul aria-labelledby={HEADING_ID} className="flex flex-col divide-y rounded-lg border">
          {suggestions.map((suggestion) => (
            <SuggestionRow
              key={suggestion.id}
              suggestion={suggestion}
              account={accounts.find((account) => account.id === suggestion.account_id)}
              onDone={(said) => {
                setNotice(said)
                // The row goes: focus stays in the section.
                requestAnimationFrame(() => heading.current?.focus())
              }}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function SuggestionRow({
  suggestion,
  account,
  onDone,
}: {
  suggestion: Suggestion
  account: Account | undefined
  onDone: (notice: string) => void
}): ReactElement {
  const { t, i18n } = useTranslation(FILTERS_NS)
  const timeZone = useTimeZone()
  const suggestionsChanged = useSuggestionsChanged()
  const ruleSetsChanged = useRuleSetsChanged()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const question = suggestionQuestion(t, i18n.language, suggestion)
  const filter = suggestion.filter_name ?? ''

  async function act(run: () => Promise<unknown>, said: string, changesFilters: boolean): Promise<void> {
    if (pending) {
      return
    }
    setPending(true)
    setError(null)
    try {
      await run()
      if (changesFilters) {
        ruleSetsChanged()
      }
      suggestionsChanged()
      onDone(said)
    } catch (failure) {
      setError(filterErrorMessage(t, failure, t('filters.actionFailed')))
    } finally {
      setPending(false)
    }
  }

  const dismissed = t('filters.suggestions.dismissed', { question })
  const never = t(`filters.suggestions.never.${neverFor(suggestion.keys)}`)

  const where = [
    account?.display_name,
    suggestion.kind === 'new' || suggestion.kind === 'extend' ? folderName(suggestion.folder) : null,
  ]
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join(' · ')

  return (
    <li className="flex flex-col gap-2 p-3">
      <p className="font-medium break-words">{question}</p>
      <p className="text-sm text-muted-foreground">
        {suggestionGrounds(t, suggestion)}
        {suggestion.first_at !== null && suggestion.last_at !== null && suggestion.agree > 0 && (
          <>
            {' '}
            {t('filters.suggestions.between', {
              first: formatDay(i18n.language, suggestion.first_at, timeZone),
              last: formatDay(i18n.language, suggestion.last_at, timeZone),
            })}
          </>
        )}
      </p>
      {(suggestion.kind === 'new' || suggestion.kind === 'extend') && (
        <p className="text-sm text-muted-foreground">
          {where !== '' && <>{where} · </>}
          {t('filters.suggestions.matchingNow', { count: suggestion.matching_now })}
        </p>
      )}
      {suggestion.evidence.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            {t('filters.suggestions.evidence', { count: suggestion.evidence.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {suggestion.evidence.map((item, index) => (
              <li key={index} className="flex flex-wrap gap-x-2 break-all">
                <span className="text-muted-foreground tabular-nums">{formatDay(i18n.language, item.at, timeZone)}</span>
                {item.ref !== null && suggestion.account_id !== null ? (
                  <Link
                    to="/mail"
                    search={{ account: suggestion.account_id, message: item.ref }}
                    className="underline underline-offset-4"
                  >
                    {item.sender}
                  </Link>
                ) : (
                  <span>{item.sender}</span>
                )}
                <span className="text-muted-foreground">{folderName(item.folder)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {suggestion.kind === 'new' && (
          <Button asChild size="sm" className="pointer-coarse:min-h-11">
            <Link to="/filters/new" search={{ suggestion: suggestion.id }}>
              {t('filters.suggestions.create')}
            </Link>
          </Button>
        )}
        {suggestion.kind === 'extend' && (
          <Button
            size="sm"
            className="pointer-coarse:min-h-11"
            aria-disabled={pending}
            onClick={() => void act(() => acceptSuggestion(suggestion.id), t('filters.suggestions.extended', { filter }), true)}
          >
            {t('filters.suggestions.extend')}
          </Button>
        )}
        {suggestion.kind === 'disable' && (
          <Button
            size="sm"
            className="pointer-coarse:min-h-11"
            aria-disabled={pending}
            onClick={() => void act(() => acceptSuggestion(suggestion.id), t('filters.suggestions.disabled', { filter }), true)}
          >
            {t('filters.suggestions.disable')}
          </Button>
        )}
        {suggestion.kind !== 'new' && suggestion.rule_set_id !== null && (
          <Button asChild size="sm" variant={suggestion.kind === 'review' ? 'default' : 'outline'} className="pointer-coarse:min-h-11">
            <Link to="/filters/$ruleSetId" params={{ ruleSetId: String(suggestion.rule_set_id) }}>
              {t('filters.suggestions.open')}
            </Link>
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="pointer-coarse:min-h-11"
          aria-disabled={pending}
          aria-label={t('filters.suggestions.dismissLabel', { question })}
          onClick={() => void act(() => dismissSuggestion(suggestion.id), dismissed, false)}
        >
          {t('filters.suggestions.dismiss')}
        </Button>
        {(suggestion.kind === 'new' || suggestion.kind === 'extend') && (
          <Button
            size="sm"
            variant="ghost"
            className="pointer-coarse:min-h-11"
            aria-disabled={pending}
            aria-label={t('filters.suggestions.neverLabel', { label: never, who: keysLabel(t, i18n.language, suggestion.keys) })}
            onClick={() => void act(() => dismissSuggestion(suggestion.id, true), dismissed, false)}
          >
            {never}
          </Button>
        )}
      </div>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}

/** Which "Never for this …" a suggestion's keys take. */
function neverFor(keys: Suggestion['keys']): 'from' | 'senders' | 'list' | 'domain' {
  if (keys.length > 1) {
    return 'senders'
  }
  return keys[0]?.kind ?? 'from'
}
