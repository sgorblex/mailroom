import { z } from 'zod'
import { type AccountId, accountIdSchema } from './accounts.ts'
import { apiDelete, apiGetJson, apiPatchJson, apiPostJson, apiPutJson } from './http.ts'
import { matchBody, type SearchQuery } from './mail.ts'

export const TRIGGERS = ['automatic', 'scheduled', 'manual'] as const
export type Trigger = (typeof TRIGGERS)[number]

/** The mark a rule set limits itself to, cleared once a message is handled: none is every message. */
export const MARKERS = ['none', 'starred', 'handled'] as const
export type Marker = (typeof MARKERS)[number]

/**
 * A filter spec (`{"criterion": …, "action": …}`), kept as the server sent it: the
 * server validates it, and the editor reads it with `@/filters/spec.ts`.
 */
const specSchema = z.record(z.string(), z.unknown())

export const filterSchema = z.object({
  id: z.number(),
  rule_set_id: z.number(),
  position: z.number(),
  name: z.string(),
  enabled: z.boolean(),
  spec: specSchema,
  /** The user's last edit of its name, spec or switch. */
  updated_at: z.string(),
  /** Messages it acted on in real runs over the last 30 days, edits or not. */
  matches_30d: z.number(),
})
export type Filter = z.infer<typeof filterSchema>

/** In place of an account id: the rule sets for all accounts, run on INBOX of each one whose Run filters is on. */
export const ALL_ACCOUNTS = 'all'
/** An account, or `ALL_ACCOUNTS`. */
export type RuleSetAccount = AccountId | typeof ALL_ACCOUNTS

/** A folder of one of the user's accounts that a rule set on chosen folders runs on. */
const sourceSchema = z.object({ account_id: accountIdSchema, folder: z.array(z.string()) })
export type Source = z.infer<typeof sourceSchema>

/** Most folders a rule set on chosen folders runs on. */
export const MAX_SOURCES = 50

export const ruleSetSchema = z.object({
  id: z.number(),
  account_id: z.union([accountIdSchema, z.literal(ALL_ACCOUNTS)]),
  /** Empty for a rule set on chosen folders. */
  folder: z.array(z.string()),
  /** The folders of a rule set on chosen folders (one for all accounts); `null` for any other. */
  sources: z.array(sourceSchema).nullable().default(null),
  name: z.string(),
  trigger: z.enum(TRIGGERS),
  interval_minutes: z.number().nullable().optional(),
  marker: z.enum(MARKERS),
  enabled: z.boolean(),
  /** Why the app turned it off (`<code>: <message>`), until the user turns it on; `null` otherwise. */
  disabled_reason: z.string().nullable().default(null),
  /** The user chose to keep its schedule: no offer to switch it to Automatic. */
  schedule_kept: z.boolean().default(false),
})
export type RuleSet = z.infer<typeof ruleSetSchema>

/** A filter as a rule set's list gives it: what the search of rule sets reads. */
const filterBriefSchema = filterSchema.pick({ name: true, enabled: true, spec: true })
export type FilterBrief = z.infer<typeof filterBriefSchema>

const ruleSetListedSchema = ruleSetSchema.extend({
  /** In order, disabled ones too. */
  filters: z.array(filterBriefSchema),
})
export type RuleSetListed = z.infer<typeof ruleSetListedSchema>

const ruleSetWithFiltersSchema = ruleSetSchema.extend({
  filters: z.array(filterSchema),
  /** Automatic would miss marks other apps set that it reads: its folder's are not seen. */
  automatic_misses_marks: z.boolean(),
})
export type RuleSetWithFilters = z.infer<typeof ruleSetWithFiltersSchema>

/**
 * What a rule set is made or edited with; `interval_minutes` only for a `scheduled` one. A rule set
 * for all accounts takes `sources` in place of `folder` to run on chosen folders.
 */
export type RuleSetFields = RuleSetPlace & {
  name: string
  trigger: Trigger
  interval_minutes: number | null
  marker: Marker
  enabled: boolean
}

/** Where a rule set runs: its folder, or (for all accounts) the folders chosen. */
export type RuleSetPlace = { folder: string[]; sources?: never } | { sources: Source[]; folder?: never }

/** Whether the rule set runs on folders chosen of any accounts. */
export function onChosenFolders(ruleSet: Pick<RuleSet, 'sources'>): boolean {
  return ruleSet.sources !== null
}

export interface FilterFields {
  name: string
  enabled: boolean
  spec: Record<string, unknown>
}

/** A message a filter matched, as the engine summarises it. Mail content: shown as text only. */
const matchedMessageSchema = z.object({
  uid: z.number(),
  from: z.string().nullable(),
  subject: z.string().nullable(),
  date: z.string().nullable(),
})
export type MatchedMessage = z.infer<typeof matchedMessageSchema>

const filterReportSchema = z.object({
  /** The filter this entry is about. */
  filter_id: z.number(),
  spec: specSchema.nullable(),
  action: z.string(),
  matched: z.array(matchedMessageSchema),
  /** How many matched, when a run's report keeps only the first ones in `matched`. */
  matched_total: z.number().optional(),
  executed: z.boolean(),
})
export type FilterReport = z.infer<typeof filterReportSchema>

/** The filter engine's report of one folder run: per filter that ran, what it matched and did. */
const runReportSchema = z.object({
  folder: z.array(z.string()),
  dry_run: z.boolean(),
  filters: z.array(filterReportSchema),
  error: z.string().nullable().optional(),
  /** A dry run looks at this many newest messages when the folder holds more. */
  limited_to_newest: z.number().nullable().optional(),
})
export type RunReport = z.infer<typeof runReportSchema>

const runSchema = z.object({
  id: z.number(),
  rule_set_id: z.number(),
  /** The account it ran on: its rule set's, or one of a rule set for all accounts. */
  account_id: accountIdSchema,
  /** The folder of a rule set on chosen folders it ran on; `null` for any other. */
  folder: z.array(z.string()).nullable().default(null),
  trigger: z.string(),
  /**
   * What queued it: `arrival`, `mark`, `rule_set` (another rule set's run), `schedule`, `user` or
   * `agent` (Run now or a dry run); `null` for a Run now or dry run older than it.
   */
  cause: z.string().nullable().default(null),
  /** For `rule_set`: that rule set, while its run is kept. */
  woken_by_rule_set: z.object({ id: z.number(), name: z.string() }).nullable().default(null),
  /** Its place in a chain of runs waking one another: 0 unless a run woke it. */
  depth: z.number().default(0),
  /** Its actions concerned rule sets it did not wake, its chain having reached the limit. */
  chain_stopped: z.boolean().default(false),
  dry_run: z.boolean(),
  created_at: z.string(),
  /** `null` while queued. */
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  result: runReportSchema.nullable(),
  error: z.string().nullable(),
})
export type Run = z.infer<typeof runSchema>

/** A filter drafted from a message: `spec` uses the first of `criteria`, narrowest first. */
const messageDraftSchema = z.object({ spec: specSchema, criteria: z.array(specSchema), name: z.string() })
export type MessageDraft = z.infer<typeof messageDraftSchema>

/** A filter drafted from a search; `dropped` names the search's fields no criterion matches. */
const searchDraftSchema = z.object({ spec: specSchema, dropped: z.array(z.string()) })
export type SearchDraft = z.infer<typeof searchDraftSchema>

const folderSchema = z.object({ path: z.array(z.string()) })
export type Folder = z.infer<typeof folderSchema>

const filterSettingsSchema = z.object({ run_filters: z.boolean() })

const ruleSet = (id: number): string => `/api/v1/rule-sets/${String(id)}`
const account = (accountId: RuleSetAccount): string => `/api/v1/accounts/${String(accountId)}`
const accountRuleSets = (accountId: RuleSetAccount): string => `${account(accountId)}/rule-sets`
/** `path`, on `accountId` when given, and on its `folder` (a rule set on chosen folders). */
const onAccount = (path: string, accountId: AccountId | undefined, folder?: string[]): string => {
  if (accountId === undefined) {
    return path
  }
  const query = new URLSearchParams({ account_id: String(accountId) })
  for (const segment of folder ?? []) {
    query.append('folder', segment)
  }
  return `${path}?${query.toString()}`
}

export function listFolders(accountId: AccountId, signal?: AbortSignal): Promise<Folder[]> {
  return apiGetJson(`${account(accountId)}/folders`, { init: { signal }, schema: z.array(folderSchema) })
}

export async function setRunFilters(accountId: AccountId, runFilters: boolean): Promise<boolean> {
  const settings = await apiPutJson(
    `${account(accountId)}/filter-settings`,
    { run_filters: runFilters },
    { schema: filterSettingsSchema },
  )
  return settings.run_filters
}

/** The filter engine's JSON Schema of a filter spec: the editor builds its fields from it. */
export function getFilterSchema(signal?: AbortSignal): Promise<unknown> {
  return apiGetJson('/api/v1/filters/schema', { init: { signal } })
}

/** A filter the editor starts from, made from the message's List-Id and sender; saves nothing. */
export function draftFromMessage(ref: string, signal?: AbortSignal): Promise<MessageDraft> {
  return apiGetJson(`/api/v1/mail/messages/${encodeURIComponent(ref)}/filter-draft`, {
    init: { signal },
    schema: messageDraftSchema,
  })
}

/** A filter the editor starts from, made from a search; where it searches is no criterion. */
export function draftFromSearch(query: SearchQuery, signal?: AbortSignal): Promise<SearchDraft> {
  return apiPostJson('/api/v1/filters/draft-from-search', matchBody({ query: { ...query, view: undefined }, subfolders: false }), {
    init: { signal },
    schema: searchDraftSchema,
  })
}

/** Another mail client's filters, as an import reads them: a Sieve script or Thunderbird's `msgFilterRules.dat`. */
export type ImportFormat = 'sieve' | 'thunderbird'

/** Text an import reads, at most (`MAX_IMPORT_BYTES`). */
export const MAX_IMPORT_LENGTH = 256 * 1024

const importDraftSchema = z.object({
  filters: z.array(
    z.object({
      name: z.string(),
      enabled: z.boolean(),
      spec: specSchema,
      left_out: z.array(z.string()),
      missing_folders: z.array(z.array(z.string())),
    }),
  ),
  skipped: z.array(z.object({ name: z.string(), code: z.string(), reason: z.string() })),
})
export type ImportDraft = z.infer<typeof importDraftSchema>

/** What importing `text` to the account would create; saves nothing. */
export function importDraft(accountId: AccountId, format: ImportFormat, text: string): Promise<ImportDraft> {
  return apiPostJson(`${account(accountId)}/filters/import-draft`, { format, text }, { schema: importDraftSchema })
}

/** The draft's filters as a new disabled, automatic rule set named `name` on the account's INBOX. */
export function importFilters(accountId: AccountId, format: ImportFormat, text: string, name: string): Promise<RuleSet> {
  return apiPostJson(`${account(accountId)}/filters/import`, { format, text, name }, { schema: ruleSetSchema })
}

/** The rule sets of `accountId`, oldest first (the order they run in on a folder), each with its filters in brief. */
export function listRuleSets(accountId: RuleSetAccount, signal?: AbortSignal): Promise<RuleSetListed[]> {
  return apiGetJson(accountRuleSets(accountId), { init: { signal }, schema: z.array(ruleSetListedSchema) })
}

export function addRuleSet(accountId: RuleSetAccount, fields: RuleSetFields): Promise<RuleSet> {
  return apiPostJson(accountRuleSets(accountId), fields, { schema: ruleSetSchema })
}

export function getRuleSet(id: number, signal?: AbortSignal): Promise<RuleSetWithFilters> {
  return apiGetJson(ruleSet(id), { init: { signal }, schema: ruleSetWithFiltersSchema })
}

export function changeRuleSet(
  id: number,
  fields: Partial<RuleSetFields & { schedule_kept: boolean }>,
): Promise<RuleSet> {
  return apiPatchJson(ruleSet(id), fields, { schema: ruleSetSchema })
}

export function removeRuleSet(id: number): Promise<null> {
  return apiDelete(ruleSet(id))
}

/** Adds a filter at the end of the rule set. */
export function addFilter(ruleSetId: number, fields: FilterFields): Promise<Filter> {
  return apiPostJson(`${ruleSet(ruleSetId)}/filters`, fields, { schema: filterSchema })
}

export function changeFilter(id: number, fields: Partial<FilterFields>): Promise<Filter> {
  return apiPatchJson(`/api/v1/filters/${String(id)}`, fields, { schema: filterSchema })
}

export function removeFilter(id: number): Promise<null> {
  return apiDelete(`/api/v1/filters/${String(id)}`)
}

/** Puts the rule set's filters in the order of `filterIds` (all of them). */
export async function reorderFilters(ruleSetId: number, filterIds: number[]): Promise<void> {
  await apiPutJson<unknown>(`${ruleSet(ruleSetId)}/order`, { filter_ids: filterIds })
}

/**
 * Evaluates the rule set against the folder's mail, changing nothing; the run joins the history.
 * A rule set for all accounts is tried on `accountId`; one on chosen folders on `folder` there.
 */
export function dryRun(ruleSetId: number, accountId?: AccountId, folder?: string[]): Promise<Run> {
  return apiPostJson(onAccount(`${ruleSet(ruleSetId)}/dry-run`, accountId, folder), undefined, {
    schema: runSchema,
  })
}

/**
 * Queues a run for the worker: the runs queued. A rule set of one account answers its run, one for
 * all accounts the list of them (one per account, or per folder on chosen folders).
 */
export function runNow(ruleSetId: number): Promise<Run[]> {
  return apiPostJson(`${ruleSet(ruleSetId)}/run`, undefined, {
    schema: z.union([z.array(runSchema), runSchema.transform((run) => [run])]),
  })
}

/** The rule set's runs, newest first. */
export function listRuns(ruleSetId: number, signal?: AbortSignal): Promise<Run[]> {
  return apiGetJson(`${ruleSet(ruleSetId)}/runs`, { init: { signal }, schema: z.array(runSchema) })
}
