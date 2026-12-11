import { z } from 'zod'

import { type AccountId, accountIdSchema } from './accounts.ts'
import { apiDelete, apiGetJson, apiPatchJson, apiPostJson, apiPutJson } from './http.ts'
import { BUILT_IN_VIEWS, withQuery, type ViewKey } from './mail.ts'

const base = '/api/v1/mail'
const quickViewsPath = `${base}/quick-views`

/** The parts of a row a quick view may leave out; its subject always shows. */
export const ROW_PARTS = ['sender', 'preview', 'date', 'folder', 'attachment', 'answered', 'star', 'handled'] as const
export type RowPart = (typeof ROW_PARTS)[number]

/** A list: a folder of an account, or a view (a saved view's id, or a built-in one). */
export type Place = { account: AccountId; folder: string } | { view: ViewKey }

const placeSchema = z
  .object({
    account_id: accountIdSchema.nullish(),
    folder: z.string().nullish(),
    view: z.union([z.number(), z.enum(BUILT_IN_VIEWS)]).nullish(),
  })
  .transform((place, ctx): Place => {
    if (place.view != null) {
      return { view: place.view }
    }
    if (place.account_id == null || place.folder == null) {
      ctx.addIssue({ code: 'custom', message: 'neither a folder nor a view' })
      return z.NEVER
    }
    return { account: place.account_id, folder: place.folder }
  })

/** A quick view: a filter (a line of the search syntax, criteria only), an order and what its rows show, for any list. */
const quickViewSchema = z.object({
  id: z.number(),
  name: z.string(),
  /** `null` keeps every message. */
  query: z.string().nullable(),
  order: z.enum(['newest', 'oldest']),
  hidden: z.array(z.enum(ROW_PARTS)),
  /** The lists it is offered above; `null`, every one. */
  places: z.array(placeSchema).nullable(),
  /** The lists that open with it. */
  default_in: z.array(placeSchema),
})
export type QuickView = z.infer<typeof quickViewSchema>

const quickViewsSchema = z.object({ quick_views: z.array(quickViewSchema) })

/** Of one quick view, as the server keeps them: `MAX_PLACES`. */
export const MAX_QUICK_VIEW_PLACES = 100
export const MAX_QUICK_VIEW_NAME = 100

/** What a quick view is made of, or changed to. */
export interface QuickViewFields {
  name: string
  query: string | null
  order: QuickView['order']
  hidden: RowPart[]
  places: Place[] | null
  /** Whether a list opens with it. */
  defaultHere?: { place: Place; on: boolean }
}

function placeBody(place: Place): object {
  return 'view' in place ? { view: place.view } : { account_id: place.account, folder: place.folder }
}

function fieldsBody({ places, defaultHere, ...fields }: QuickViewFields): object {
  return {
    ...fields,
    places: places?.map(placeBody) ?? null,
    default_here: defaultHere === undefined ? undefined : { place: placeBody(defaultHere.place), on: defaultHere.on },
  }
}

/** The user's quick views, in their order; *All*, built in, is not among them. */
export async function listQuickViews(signal?: AbortSignal): Promise<QuickView[]> {
  return (await apiGetJson(quickViewsPath, { init: { signal }, schema: quickViewsSchema })).quick_views
}

/** Adds a quick view, last. */
export function createQuickView(fields: QuickViewFields): Promise<QuickView> {
  return apiPostJson(quickViewsPath, fieldsBody(fields), { schema: quickViewSchema })
}

export function changeQuickView(id: number, fields: QuickViewFields): Promise<QuickView> {
  return apiPatchJson(`${quickViewsPath}/${String(id)}`, fieldsBody(fields), { schema: quickViewSchema })
}

export async function deleteQuickView(id: number): Promise<void> {
  await apiDelete(`${quickViewsPath}/${String(id)}`)
}

/** Puts the quick views in the order of `ids`, every one of them once; the quick views as ordered. */
export async function reorderQuickViews(ids: number[]): Promise<QuickView[]> {
  return (await apiPutJson(`${quickViewsPath}/order`, { quick_view_ids: ids }, { schema: quickViewsSchema })).quick_views
}

/** Has `place` open with the quick view `id`, offered there too; `null`, whole. The quick views as they are then. */
export async function setDefaultQuickView(place: Place, id: number | null): Promise<QuickView[]> {
  const body = { place: placeBody(place), quick_view_id: id }
  return (await apiPutJson(`${quickViewsPath}/default`, body, { schema: quickViewsSchema })).quick_views
}

const leftOutSchema = z.object({ left_out: z.number() })

/**
 * How many messages of `place` the quick view's filter leaves out (`grouped`: conversations, where
 * the index reads it), the folder read with its `subfolders`, or *All inboxes* with INBOX's. A view
 * by role is not counted.
 */
export async function countLeftOut(
  place: Place,
  quickView: number,
  { subfolders = false, grouped = false }: { subfolders?: boolean; grouped?: boolean },
  signal?: AbortSignal,
): Promise<number> {
  const list = 'view' in place ? `views/${String(place.view)}` : `accounts/${String(place.account)}`
  const path = withQuery(`${base}/${list}/quick-views/${String(quickView)}/left-out`, {
    folder: 'view' in place ? undefined : place.folder,
    subfolders: subfolders ? true : undefined,
    group: grouped ? 'thread' : undefined,
  })
  return (await apiGetJson(path, { init: { signal }, schema: leftOutSchema })).left_out
}
