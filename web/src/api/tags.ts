import { z } from 'zod'

import { apiDelete, apiGetJson, apiPatchJson, apiPostJson, apiPutJson } from './http.ts'
import { organizeAnswerSchema, type OrganizeGroup } from './mail.ts'

const tagsPath = '/api/v1/mail/tags'

/** The palette a tag is coloured from, readable in light and dark (`docs/requirements/tags.md`). */
export const TAG_COLOURS = ['gray', 'blue', 'violet', 'green', 'terracotta', 'rose', 'amber', 'teal'] as const
export type TagColour = (typeof TAG_COLOURS)[number]

/** As the server keeps them: `MAX_USER_TAGS` (tags a user may have), `MAX_TAG_NAME`. */
export const MAX_TAGS = 50
export const MAX_TAG_NAME = 40
/** Of one change of messages' tags, added and taken off together: mailroom-core's `MAX_TAGS`. */
export const MAX_TAG_CHANGE = 10

const tagSchema = z.object({
  id: z.number(),
  name: z.string(),
  colour: z.enum(TAG_COLOURS),
  /** The IMAP keyword the tag is kept as, which filters name it by; it never changes. */
  keyword: z.string(),
  position: z.number(),
})
export type Tag = z.infer<typeof tagSchema>

const tagsSchema = z.array(tagSchema)

/** The user's tags, in their order. */
export function listTags(signal?: AbortSignal): Promise<Tag[]> {
  return apiGetJson(tagsPath, { init: { signal }, schema: tagsSchema })
}

/** Makes a tag, last; `tag_exists` and `too_many` are refused. */
export function createTag(name: string, colour: TagColour): Promise<Tag> {
  return apiPostJson(tagsPath, { name, colour }, { schema: tagSchema })
}

/** Renames or recolours a tag: its keyword stays, so the mail it is on stays tagged. */
export function changeTag(id: number, change: { name?: string; colour?: TagColour }): Promise<Tag> {
  return apiPatchJson(`${tagsPath}/${String(id)}`, change, { schema: tagSchema })
}

/** Takes the tag off the user's list (the mail keeps it); refused as `tag_in_use` while a filter names it. */
export async function deleteTag(id: number): Promise<void> {
  await apiDelete(`${tagsPath}/${String(id)}`)
}

/** Puts the tags in the order of `ids`, every one of them once; the tags as ordered. */
export function reorderTags(ids: number[]): Promise<Tag[]> {
  return apiPutJson(`${tagsPath}/order`, { ids }, { schema: tagsSchema })
}

/** Adds and removes tags (by id) on the messages, each group's `flags` reading each one's tags back. */
export async function tagMessages(
  refs: readonly string[],
  change: { add?: readonly number[]; remove?: readonly number[] },
  signal?: AbortSignal,
): Promise<OrganizeGroup[]> {
  const body = { refs, add: change.add ?? [], remove: change.remove ?? [] }
  return (await apiPostJson('/api/v1/mail/messages/tag', body, { init: { signal }, schema: organizeAnswerSchema })).results
}
