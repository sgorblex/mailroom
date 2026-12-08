import type { TFunction } from 'i18next'

import type { FilterBrief, RuleSetListed } from '@/api/filters.ts'
import { folded } from '@/lib/folded.ts'

import { choiceLabel, folderLabel, placeLabel, triggerSummary, typeLabel } from './describe.ts'

/** The words of a search of rule sets, folded: each must occur for a rule set to be found. */
export function searchWords(query: string): string[] {
  return folded(query)
    .split(/\s+/)
    .filter((word) => word !== '')
}

/**
 * What a spec reads as for a search, in the reader's language: each leaf's type, its values as
 * they are (an address, words of a subject, a number of days), a folder by its path, a choice by its name too, an
 * account by its name.
 */
function specText(t: TFunction, spec: unknown, accountName: (id: number) => string | undefined): string[] {
  if (Array.isArray(spec)) {
    return spec.every((segment) => typeof segment === 'string')
      ? [folderLabel(spec)]
      : spec.flatMap((each) => specText(t, each, accountName))
  }
  if (typeof spec !== 'object' || spec === null) {
    return []
  }
  return Object.entries(spec).flatMap(([key, value]): string[] => {
    if (key === 'type' && typeof value === 'string') {
      return [typeLabel(t, value)]
    }
    if (typeof value === 'string') {
      return /^[a-z_]+$/.test(value) ? [value, choiceLabel(t, value)] : [value]
    }
    if (typeof value === 'number') {
      // An account by its name; any other number (days, a size) as written.
      return key === 'account' ? [accountName(value) ?? ''] : [String(value)]
    }
    return specText(t, value, accountName)
  })
}

/** How a rule set is searched: where it is and how it runs, and each of its filters' contents. */
export interface Searchable {
  /** Its name, account, folder, trigger, mark and switch, in the reader's language. */
  about: string
  /** Each filter's name and spec, folded. */
  filters: { name: string; text: string }[]
}

export function searchable(
  t: TFunction,
  ruleSet: RuleSetListed,
  /** Its account's name, or `All accounts`. */
  where: string,
  accountName: (id: number) => string | undefined,
): Searchable {
  const about = [
    ruleSet.name,
    where,
    placeLabel(t, ruleSet),
    ...(ruleSet.sources ?? []).map((source) => folderLabel(source.folder)),
    triggerSummary(t, ruleSet),
    t(`filters.triggers.${ruleSet.trigger}`),
    // The palette's words for it too, in common: the palette has no filters namespace.
    t(`palette.ruleSetTriggers.${ruleSet.trigger}`, { ns: 'common' }),
    ruleSet.marker === 'none' ? '' : t(`filters.ruleSet.markerShort.${ruleSet.marker}`),
    ruleSet.enabled ? t('filters.ruleSet.isEnabled') : t('filters.ruleSet.isDisabled'),
  ].join(' ')
  return {
    about: folded(about),
    filters: ruleSet.filters.map((filter: FilterBrief) => ({
      name: filter.name,
      text: folded([filter.name, ...specText(t, filter.spec, accountName)].join(' ')),
    })),
  }
}

/**
 * Whether every one of `words` occurs in the rule set, in what it is about or in its filters; with
 * the names of the filters that hold a word, where its name and settings alone do not hold them
 * all. `null` when it is not found.
 */
export function findIn(words: readonly string[], { about, filters }: Searchable): { filters: string[] } | null {
  const inFilters = (word: string): boolean => filters.some((filter) => filter.text.includes(word))
  if (!words.every((word) => about.includes(word) || inFilters(word))) {
    return null
  }
  if (words.every((word) => about.includes(word))) {
    return { filters: [] }
  }
  return {
    filters: filters
      .filter((filter) => words.some((word) => !about.includes(word) && filter.text.includes(word)))
      .map((filter) => filter.name),
  }
}
