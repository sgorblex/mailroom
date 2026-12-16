import type { TFunction } from 'i18next'

import type { Args, CriterionNode, Leaf, SpecModel } from './spec.ts'
import type { ArgField, LeafDef, Vocabulary } from './vocabulary.ts'

/**
 * What wording a spec needs: the reader's strings and language, the schema's leaves, and an
 * account's name by its id (else the id shows).
 */
export interface Wording {
  t: TFunction
  language: string
  vocabulary: Vocabulary
  accountName?: (id: number) => string
  /** A tag's name by its keyword (else the keyword shows). */
  tagName?: (keyword: string) => string | undefined
}

/** A leaf type's name for people; a type the locale does not know shows as it is. */
export function typeLabel(t: TFunction, type: string): string {
  return t(`filterTypes.${type}`, { defaultValue: type })
}

export function argLabel(t: TFunction, name: string): string {
  return t(`filterArgs.${name}`, { defaultValue: name })
}

export function choiceLabel(t: TFunction, value: string): string {
  return t(`filterChoices.${value}`, { defaultValue: value })
}

/** A folder path for people: its segments joined. */
export function folderLabel(path: readonly string[]): string {
  return path.join(' / ')
}

/** Chosen folders a summary names; past them, it counts them. */
const NAMED_SOURCES = 3

/**
 * Where a rule set runs, for people: its folder, or its chosen folders (each once by name, as few
 * as `NAMED_SOURCES`, else how many).
 */
export function placeLabel(t: TFunction, ruleSet: { folder: readonly string[]; sources: readonly { folder: readonly string[] }[] | null }): string {
  if (ruleSet.sources === null) {
    return folderLabel(ruleSet.folder)
  }
  const names = [...new Set(ruleSet.sources.map((source) => folderLabel(source.folder)))]
  return ruleSet.sources.length <= NAMED_SOURCES
    ? t('filters.chosen.named', { folders: names.join(', '), count: ruleSet.sources.length })
    : t('filters.chosen.counted', { count: ruleSet.sources.length })
}

/** Whether path segments name INBOX, whatever its case. */
export function isInbox(folder: readonly string[]): boolean {
  return folder.length === 1 && folder[0]?.toUpperCase() === 'INBOX'
}

/** A `YYYY-MM-DD` date in the reader's language; anything else as it is. */
function formatDate(language: string, value: string): string {
  const date = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime())) {
    return value
  }
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
}

/**
 * One argument's value for a phrase: a choice by its name, a folder by its path, a date formatted,
 * an account or a tag by its name.
 */
function argValue(wording: Wording, field: ArgField | undefined, value: unknown): string | undefined {
  const { t, language } = wording
  if (typeof value === 'string') {
    if (field?.kind === 'choice') {
      return t(`filterPhraseChoices.${value}`, { defaultValue: choiceLabel(t, value) })
    }
    if (field?.kind === 'tag') {
      return wording.tagName?.(value) ?? value
    }
    return field?.kind === 'date' ? formatDate(language, value) : value
  }
  if (typeof value === 'number') {
    const name = field?.kind === 'account' ? wording.accountName?.(value) : undefined
    // Before the accounts are loaded, a name is empty.
    return name === undefined || name === '' ? String(value) : name
  }
  if (Array.isArray(value) && field?.kind === 'textList') {
    return listValue(wording, value.map(String))
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? undefined : folderLabel(value.map(String))
  }
  return undefined
}

/** Texts listed in a phrase, each quoted: the first few, then how many more. */
const LISTED_IN_PHRASE = 3

function listValue({ t, language }: Wording, items: string[]): string | undefined {
  if (items.length === 0) {
    return undefined
  }
  const quoted = (item: string): string => t('filterPhraseParts.quoted', { value: item })
  if (items.length > LISTED_IN_PHRASE) {
    const first = items.slice(0, LISTED_IN_PHRASE - 1).map(quoted).join(', ')
    return t('filterPhraseParts.andMore', { first, count: items.length - LISTED_IN_PHRASE + 1 })
  }
  return new Intl.ListFormat(language, { type: 'disjunction' }).format(items.map(quoted))
}

function leafDef(defs: LeafDef[], type: string): LeafDef | undefined {
  return defs.find((def) => def.type === type)
}

/** `To`'s "or Cc" and "or Bcc", for the leaves that take `incl_cc` and `incl_bcc`. */
function alsoHeaders(t: TFunction, args: Args): string {
  const cc = args['incl_cc'] === true
  const bcc = args['incl_bcc'] === true
  if (cc && bcc) {
    return t('filterPhraseParts.alsoCcBcc')
  }
  if (cc) {
    return t('filterPhraseParts.alsoCc')
  }
  return bcc ? t('filterPhraseParts.alsoBcc') : ''
}

/** The way a type the locale has no phrase for reads: its name and its values. */
function fallbackLeaf(wording: Wording, def: LeafDef | undefined, leaf: Leaf): string {
  const { t } = wording
  const values = Object.entries(leaf.args).flatMap(([name, value]) => {
    const field = def?.args.find((arg) => arg.name === name)?.field
    if (value === true) {
      return [argLabel(t, name).toLowerCase()]
    }
    const shown = argValue(wording, field, value)
    if (shown === undefined) {
      return []
    }
    const typed = typeof value === 'string' && field?.kind !== 'choice'
    return [typed ? t('filterPhraseParts.quoted', { value: shown }) : shown]
  })
  const label = typeLabel(t, leaf.type)
  return values.length === 0 ? label : `${label}: ${values.join(', ')}`
}

/**
 * The phrase a leaf reads with: the trash action names its folder only when it has one, and an
 * age in minutes or hours reads in its unit.
 */
function phraseKey(leaf: Leaf, values: Record<string, unknown>): string {
  if (leaf.type === 'older_than_age' && typeof leaf.args['unit'] === 'string') {
    return `older_than_age_${leaf.args['unit']}`
  }
  if (leaf.type === 'trash' && values['folder'] !== undefined) {
    return 'trash_to'
  }
  if (leaf.type === 'from_domain' && leaf.args['incl_subdomains'] === true) {
    return 'from_domain_subdomains'
  }
  return leaf.type
}

function describeLeaf(wording: Wording, defs: LeafDef[], leaf: Leaf): string {
  const { t } = wording
  const def = leafDef(defs, leaf.type)
  const values: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(leaf.args)) {
    values[name] = argValue(wording, def?.args.find((arg) => arg.name === name)?.field, value)
  }
  const count = Object.values(leaf.args).find((value) => typeof value === 'number')
  const key = phraseKey(leaf, values)
  const phrase = t(`filterPhrases.${key}`, {
    ...values,
    also: alsoHeaders(t, leaf.args),
    ...(count === undefined ? {} : { count }),
    defaultValue: '',
  })
  return phrase === '' ? fallbackLeaf(wording, def, leaf) : phrase
}

export function describeCriterion(wording: Wording, node: CriterionNode, nested = false): string {
  const { t } = wording
  switch (node.kind) {
    case 'leaf':
      return describeLeaf(wording, wording.vocabulary.criteria, node)
    case 'not':
      return t('filters.summary.not', { criterion: describeCriterion(wording, node.child, true) })
    case 'and':
    case 'or': {
      const joined = node.children
        .map((child) => describeCriterion(wording, child, true))
        .join(` ${t(`filters.summary.${node.kind}`)} `)
      return nested && node.children.length > 1 ? `(${joined})` : joined
    }
  }
}

export function describeActions(wording: Wording, actions: Leaf[]): string {
  return actions
    .map((action) => describeLeaf(wording, wording.vocabulary.actions, action))
    .join(wording.t('filters.summary.then'))
}

/** A filter in a sentence: "If the sender contains “news@”, move to Archive". */
export function describeSpec(wording: Wording, model: SpecModel): string {
  const action = describeActions(wording, model.actions)
  if (model.criterion.kind === 'leaf' && model.criterion.type === 'anything') {
    return wording.t('filters.summary.always', { action })
  }
  return wording.t('filters.summary.rule', { criterion: describeCriterion(wording, model.criterion), action })
}

/** When a rule set runs, for people. */
export function triggerSummary(
  t: TFunction,
  ruleSet: { trigger: string; interval_minutes?: number | null },
): string {
  if (ruleSet.trigger === 'scheduled') {
    return t('filters.triggerSummary.scheduled', { count: ruleSet.interval_minutes ?? 0 })
  }
  return t(`filters.triggerSummary.${ruleSet.trigger}`, { defaultValue: ruleSet.trigger })
}
