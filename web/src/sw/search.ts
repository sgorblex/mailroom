import { OFFLINE_CACHE } from '@/offline/config.ts'
import {
  devicePage,
  deviceSearchOf,
  type DeviceAnswer,
  type KeptFolder,
  type KeptItem,
  type KeptMail,
  type KeptSurroundings,
  type KeptView,
} from '@/offline/device-search.ts'
import { isListPath, keptText, type KeptIndex } from '@/offline/policy.ts'

/**
 * What the worker reads of the mail it kept to search it on the device (`offline/device-search.ts`):
 * every row of the lists it kept, each with what its kept reads add (recipients, whole text), and
 * the tags, views, quick views and folders it kept.
 */

const FOLDERS = /^\/api\/v1\/mail\/accounts\/[^/]+\/folders$/
const READ = /^\/api\/v1\/mail\/messages\/[^/]+$/

async function keptJson(url: string): Promise<unknown> {
  try {
    const kept = await caches.match(url, { cacheName: OFFLINE_CACHE })
    return kept === undefined ? null : ((await kept.json()) as unknown)
  } catch {
    return null
  }
}

function isItem(value: unknown): value is KeptItem {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const item = value as Record<string, unknown>
  const from = item['from'] as Record<string, unknown> | null | undefined
  const flags = item['flags'] as Record<string, unknown> | null | undefined
  return (
    typeof item['ref'] === 'string' &&
    typeof item['account_id'] === 'number' &&
    typeof item['folder'] === 'string' &&
    typeof item['subject'] === 'string' &&
    typeof from?.['address'] === 'string' &&
    typeof flags?.['seen'] === 'boolean' &&
    Array.isArray(item['tags'])
  )
}

function addresses(value: unknown): { name: string; address: string }[] {
  return Array.isArray(value)
    ? value.flatMap((each: unknown) => {
        const { name, address } = (each ?? {}) as { name?: unknown; address?: unknown }
        return typeof address === 'string' ? [{ name: typeof name === 'string' ? name : '', address }] : []
      })
    : []
}

/** A message's kept read, by its index entry: the read itself, at whichever offset was kept first. */
function readUrl(reads: Record<string, number>): string | null {
  const urls = Object.keys(reads).filter((url) => READ.test(new URL(url).pathname))
  return urls.find((url) => !new URL(url).searchParams.has('offset')) ?? urls[0] ?? null
}

/** How many kept answers the worker reads at once. */
const READS_AT_ONCE = 16

/** `work` of each of `items`, `READS_AT_ONCE` at a time, in order. */
async function inTurn<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let at = next++; at < items.length; at = next++) {
      done[at] = await work(items[at] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker))
  return done
}

async function keptMail(index: KeptIndex): Promise<KeptMail[]> {
  // Each message once, with every folder a list showed it in (a view's names the listing's too).
  const rows = new Map<string, { item: KeptItem; folders: Set<string> }>()
  const lists = Object.keys(index.other).filter((url) => isListPath(new URL(url).pathname))
  for (const page of await inTurn(lists, keptJson)) {
    const messages = (page as { messages?: unknown } | null)?.messages
    for (const item of Array.isArray(messages) ? messages : []) {
      if (!isItem(item)) {
        continue
      }
      const row = rows.get(item.ref) ?? { item, folders: new Set<string>() }
      row.folders.add(item.folder)
      if (typeof item.listed_folder === 'string') {
        row.folders.add(item.listed_folder)
      }
      rows.set(item.ref, row)
    }
  }
  return inTurn([...rows.values()], async ({ item, folders }) => {
    const message = index.messages[item.ref]
    // One kept answer a message: they take longest to read.
    const url = message === undefined ? null : (keptText(message) ?? readUrl(message.reads))
    const read = (url === null ? null : await keptJson(url)) as { to?: unknown; cc?: unknown; content?: unknown; text?: { content?: unknown } } | null
    const body = read?.content ?? read?.text?.content
    return { item, folders: [...folders], to: [...addresses(read?.to), ...addresses(read?.cc)], body: typeof body === 'string' ? body : '' }
  })
}

async function surroundings(index: KeptIndex, origin: string): Promise<KeptSurroundings> {
  const tags = (await keptJson(`${origin}/api/v1/mail/tags`)) as { tags?: unknown } | unknown[] | null
  const views = (await keptJson(`${origin}/api/v1/mail/views`)) as { views?: unknown } | null
  const quick = (await keptJson(`${origin}/api/v1/mail/quick-views`)) as { quick_views?: unknown } | null
  const folders: KeptFolder[] = []
  for (const url of Object.keys(index.other)) {
    if (!FOLDERS.test(new URL(url).pathname)) {
      continue
    }
    const list = (await keptJson(url)) as { account_id?: unknown; folders?: unknown } | null
    const account = list?.account_id
    if (typeof account !== 'number' || !Array.isArray(list?.folders)) {
      continue
    }
    for (const folder of list.folders as { path?: unknown; role?: unknown; delimiter?: unknown }[]) {
      if (typeof folder.path === 'string' && !folders.some((each) => each.account_id === account && each.path === folder.path)) {
        folders.push({
          account_id: account,
          path: folder.path,
          role: typeof folder.role === 'string' ? folder.role : null,
          delimiter: typeof folder.delimiter === 'string' ? folder.delimiter : null,
        })
      }
    }
  }
  const tagList: unknown = Array.isArray(tags) ? tags : tags?.tags
  return {
    tags: (Array.isArray(tagList) ? (tagList as { id?: unknown; name?: unknown }[]) : []).flatMap((tag) =>
      typeof tag.id === 'number' && typeof tag.name === 'string' ? [{ id: tag.id, name: tag.name }] : [],
    ),
    views: (Array.isArray(views?.views) ? (views.views as Partial<KeptView>[]) : []).flatMap((view) =>
      typeof view.id === 'number' ? [{ id: view.id, sources: view.sources ?? null, query: view.query ?? null, subfolders: view.subfolders === true }] : [],
    ),
    quickViews: (Array.isArray(quick?.quick_views) ? (quick.quick_views as { id?: unknown; query?: unknown }[]) : []).flatMap((each) =>
      typeof each.id === 'number' ? [{ id: each.id, query: typeof each.query === 'string' ? each.query : null }] : [],
    ),
    folders,
  }
}

/** What the kept mail answers to the search `body` (a `POST /search` body's text), on `origin`. */
export async function searchKept(body: string, index: KeptIndex, origin: string): Promise<DeviceAnswer> {
  let asked: unknown
  try {
    asked = JSON.parse(body)
  } catch {
    return null
  }
  // What it asks is read first: one the device cannot answer reads none of the mail.
  const kept = await surroundings(index, origin)
  const search = deviceSearchOf(asked, kept)
  return search === null ? null : devicePage(search, await keptMail(index), kept)
}
