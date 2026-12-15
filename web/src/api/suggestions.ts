import { z } from 'zod'

import { accountIdSchema } from './accounts.ts'
import { apiGetJson, apiPostJson } from './http.ts'

export const SUGGESTION_KINDS = ['new', 'extend', 'disable', 'review'] as const
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number]

/** What a suggestion matches mail by: a List-Id, a sender, or a sender's domain. */
const keySchema = z.object({ kind: z.enum(['list', 'from', 'domain']), value: z.string() })
export type SuggestionKey = z.infer<typeof keySchema>

/** A message a suggestion rests on. Mail content: shown as text only. */
const evidenceSchema = z.object({
  at: z.string(),
  sender: z.string(),
  /** Where the user put it, or where it was acted on. */
  folder: z.string(),
  /** The message where the mail index holds it now. */
  ref: z.string().nullable(),
})
export type Evidence = z.infer<typeof evidenceSchema>

export const suggestionSchema = z.object({
  id: z.number(),
  kind: z.enum(SUGGESTION_KINDS),
  account_id: accountIdSchema.nullable(),
  /** The folder its filter runs on, as the server names it. */
  folder: z.string(),
  /** Its folder split as the account lists it: only in one suggestion read alone. */
  folder_path: z.array(z.string()).nullable().default(null),
  /** The filter an `extend`, `disable` or `review` is about. */
  filter_id: z.number().nullable(),
  filter_name: z.string().nullable(),
  /** The rule set of that filter. */
  rule_set_id: z.number().nullable().default(null),
  keys: z.array(keySchema),
  /** `move`, `trash`, `junk`, `star` or `handled`; `disable` or `review` for a filter's health. */
  action: z.string(),
  /** A move's folder, as the server names it. */
  destination: z.string().nullable(),
  /** The filter it makes (`new`), or the filter as it would be (`extend`). */
  spec: z.record(z.string(), z.unknown()).nullable(),
  /** A name for the filter it makes. */
  name: z.string(),
  /** Messages the user treated so. */
  agree: z.number(),
  /** Messages treated otherwise, taken back, or left where they were. */
  disagree: z.number(),
  /** Messages of the folder it would match now. */
  matching_now: z.number(),
  first_at: z.string().nullable(),
  last_at: z.string().nullable(),
  evidence: z.array(evidenceSchema),
  /** A toast offered it already. */
  offered: z.boolean(),
})
export type Suggestion = z.infer<typeof suggestionSchema>

const acceptedSchema = z.object({ rule_set_id: z.number(), filter_id: z.number() })
export type Accepted = z.infer<typeof acceptedSchema>

const SUGGESTIONS = '/api/v1/suggestions'
const one = (id: number): string => `${SUGGESTIONS}/${String(id)}`

/** The user's open suggestions, best supported first. */
export function listSuggestions(signal?: AbortSignal): Promise<Suggestion[]> {
  return apiGetJson(SUGGESTIONS, { init: { signal }, schema: z.array(suggestionSchema) })
}

/** One open suggestion, its folders split as its account lists them. */
export function getSuggestion(id: number, signal?: AbortSignal): Promise<Suggestion> {
  return apiGetJson(one(id), { init: { signal }, schema: suggestionSchema })
}

/** Does what an `extend` or `disable` suggestion proposes (a `new` one goes through the editor). */
export function acceptSuggestion(id: number): Promise<Accepted> {
  return apiPostJson(`${one(id)}/accept`, {}, { schema: acceptedSchema })
}

/** The filter editor added the suggestion's filter: it is marked accepted. */
export function acceptedSuggestion(id: number, filterId: number): Promise<null> {
  return apiPostJson(`${one(id)}/accepted`, { filter_id: filterId })
}

/** Not proposed again; with `everyAction`, nothing more for its keys. */
export function dismissSuggestion(id: number, everyAction = false): Promise<null> {
  return apiPostJson(`${one(id)}/dismiss`, { every_action: everyAction })
}

const offeredSchema = z.object({ claimed: z.boolean() })

/** Claims a toast's offer of it, once: whether this browser is the one to offer it. */
export async function offeredSuggestion(id: number): Promise<boolean> {
  const { claimed } = await apiPostJson(`${one(id)}/offered`, undefined, { schema: offeredSchema })
  return claimed
}
