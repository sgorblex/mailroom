import type { TFunction } from 'i18next'

import type { Suggestion, SuggestionKey } from '@/api/suggestions.ts'

/** Where the strings are: the Filters page's; the mail screen's offer has its own (`suggestionOffer`). */
const FILTERS_WORDS = 'filters.suggestions'

/** Who a suggestion's keys name, for people: a list, a sender, a domain, or several senders. */
export function keysLabel(t: TFunction, language: string, keys: readonly SuggestionKey[], words = FILTERS_WORDS): string {
  const named = keys.map((key) =>
    key.kind === 'list'
      ? t(`${words}.who.list`, { value: key.value })
      : key.kind === 'domain'
        ? t(`${words}.who.domain`, { value: key.value })
        : key.value,
  )
  return new Intl.ListFormat(language, { type: 'conjunction' }).format(named)
}

/** A folder as the server names it (its delimiter unknown here: shown as it is). */
export function folderName(folder: string | null): string {
  return folder ?? ''
}

/** What a suggestion asks, in words: "Always move mail from news@shop.example to Receipts?". */
export function suggestionQuestion(t: TFunction, language: string, suggestion: Suggestion, words = FILTERS_WORDS): string {
  const who = keysLabel(t, language, suggestion.keys, words)
  const filter = suggestion.filter_name ?? ''
  switch (suggestion.kind) {
    case 'disable':
      return t(`${words}.ask.disable`, { filter })
    case 'review':
      return t(`${words}.ask.review`, { filter })
    case 'extend':
      return t(`${words}.ask.extend`, { who, filter })
    case 'new':
      return t(`${words}.ask.${suggestion.action}`, {
        who,
        folder: folderName(suggestion.destination),
        defaultValue: suggestion.name,
      })
  }
}

/** What it rests on, in words: "You moved 7 messages like these to Receipts; 1 went otherwise." */
export function suggestionGrounds(t: TFunction, suggestion: Suggestion): string {
  if (suggestion.kind === 'disable') {
    return t('filters.suggestions.grounds.disable')
  }
  if (suggestion.kind === 'review') {
    return t('filters.suggestions.grounds.review', { count: suggestion.agree })
  }
  const done = t(`filters.suggestions.grounds.${suggestion.action}`, {
    count: suggestion.agree,
    folder: folderName(suggestion.destination),
    defaultValue: '',
  })
  return suggestion.disagree === 0 ? done : `${done} ${t('filters.suggestions.grounds.otherwise', { count: suggestion.disagree })}`
}
