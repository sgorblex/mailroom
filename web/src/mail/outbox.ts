import { useSyncExternalStore } from 'react'

import type { AccountId } from '@/api/accounts.ts'
import { canKeep, OFFLINE_META, readConfig } from '@/offline/config.ts'

import type { ComposeForm, InlineItem, TrayItem } from './compose-form.ts'

/**
 * The Outbox (`docs/requirements/offline.md`, *Outbox*): messages sent while Mailroom could not be
 * reached, kept on this device until it can, then sent as the composer sends. Each is kept in
 * Cache Storage beside the rest of *Offline mail* (`OFFLINE_META`), which wipes it with the rest
 * (`outboxResponse`).
 */
export const OUTBOX_PREFIX = '/offline/outbox/'

/** The pages' word to each other that the Outbox changed. */
const CHANNEL = 'mailroom-outbox'

export interface OutboxEntry {
  composeId: string
  /** The account the composer opened on. */
  account: AccountId
  /** The draft's version on the server, which the send replaces first; null when there is none. */
  ref: string | null
  answers: string | null
  forwards: string | null
  form: ComposeForm
  /** When it went in the Outbox (ms). */
  at: number
  /** The code the server refused to keep it with: it waits for the user to change it then. */
  refused: string | null
}

/** A message just put in the Outbox, waiting to be sent. */
export function newEntry(fields: Omit<OutboxEntry, 'at' | 'refused'>): OutboxEntry {
  return { ...fields, at: Date.now(), refused: null }
}

const entryPath = (composeId: string): string => `${OUTBOX_PREFIX}${encodeURIComponent(composeId)}`

/** The header of a kept entry saying how many bytes of its body are its JSON: its files follow, in
 * the order the JSON lists them. */
const ENTRY_BYTES_HEADER = 'X-Mailroom-Entry-Bytes'

/** What the JSON keeps of a file, its bytes kept after it. */
interface KeptFile {
  name: string
  type: string
  lastModified: number
  size: number
}

/** `items` with their files left out, for the JSON; the files go on `files`, in order. */
function withoutFiles<T extends TrayItem>(items: T[], files: File[]): T[] {
  return items.map((item) => {
    if (item.kind !== 'file') {
      return item
    }
    files.push(item.file)
    const { name, type, lastModified, size } = item.file
    const kept: KeptFile = { name, type, lastModified, size }
    return { ...item, file: kept }
  })
}

/** `items` with their files back from `bytes`, read on from `at`; one whose bytes are missing is dropped. */
function withFiles<T extends TrayItem>(items: T[], bytes: Uint8Array, at: { offset: number }): T[] {
  return items.flatMap((item) => {
    if (item.kind !== 'file') {
      return [item]
    }
    const kept = item.file as unknown as KeptFile
    const end = at.offset + kept.size
    if (!Number.isInteger(kept.size) || kept.size < 0 || end > bytes.byteLength) {
      return []
    }
    const file = new File([bytes.slice(at.offset, end)], kept.name, { type: kept.type, lastModified: kept.lastModified })
    at.offset = end
    return [{ ...item, file }]
  })
}

/**
 * What an entry is kept as: its JSON, then the bytes of its files. Not a multipart body, which
 * would read back the same: only bytes come out of every Cache Storage alike.
 */
export async function outboxResponse(entry: OutboxEntry): Promise<Response> {
  const files: File[] = []
  const form = { ...entry.form, inline: withoutFiles(entry.form.inline, files), tray: withoutFiles(entry.form.tray, files) }
  const json = new TextEncoder().encode(JSON.stringify({ ...entry, form }))
  const parts = [json, ...(await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer()))))]
  const body = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.byteLength
  }
  return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', [ENTRY_BYTES_HEADER]: String(json.byteLength) } })
}

function isEntry(value: unknown): value is OutboxEntry {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const entry = value as Record<string, unknown>
  const form = entry['form'] as Record<string, unknown> | null | undefined
  return (
    typeof entry['composeId'] === 'string' &&
    typeof entry['account'] === 'number' &&
    typeof entry['at'] === 'number' &&
    typeof form === 'object' &&
    form !== null &&
    Array.isArray(form['inline']) &&
    Array.isArray(form['tray'])
  )
}

/** The entry kept as `kept`, or null when it does not read as one. */
export async function entryOf(kept: Response): Promise<OutboxEntry | null> {
  const jsonBytes = Number(kept.headers.get(ENTRY_BYTES_HEADER))
  const bytes = new Uint8Array(await kept.arrayBuffer())
  if (!Number.isInteger(jsonBytes) || jsonBytes < 0 || jsonBytes > bytes.byteLength) {
    return null
  }
  let entry: unknown
  try {
    entry = JSON.parse(new TextDecoder().decode(bytes.subarray(0, jsonBytes)))
  } catch {
    return null
  }
  if (!isEntry(entry)) {
    return null
  }
  const at = { offset: jsonBytes }
  const inline = withFiles<InlineItem>(entry.form.inline, bytes, at)
  return { ...entry, form: { ...entry.form, inline, tray: withFiles(entry.form.tray, bytes, at) } }
}

async function readOne(cache: Cache, request: RequestInfo): Promise<OutboxEntry | null> {
  try {
    const kept = await cache.match(request)
    return kept === undefined ? null : await entryOf(kept)
  } catch {
    return null
  }
}

/** Every message in the Outbox, oldest first; none where this browser keeps nothing. */
export async function readOutbox(): Promise<OutboxEntry[]> {
  if (!canKeep()) {
    return []
  }
  const cache = await caches.open(OFFLINE_META)
  const requests = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith(OUTBOX_PREFIX))
  const entries = await Promise.all(requests.map((request) => readOne(cache, request)))
  return entries.filter((entry) => entry !== null).sort((a, b) => a.at - b.at)
}

/** The message `composeId` in the Outbox, or null. */
export async function readOutboxEntry(composeId: string): Promise<OutboxEntry | null> {
  if (!canKeep()) {
    return null
  }
  return readOne(await caches.open(OFFLINE_META), entryPath(composeId))
}

/** Puts `entry` in the Outbox, in place of the one of its `composeId`, while *Offline mail* is on:
 * false, it is off, and nothing was kept (turned off, it wiped the Outbox with the rest). */
export async function putOutbox(entry: OutboxEntry): Promise<boolean> {
  if ((await readConfig()) === null) {
    return false
  }
  const cache = await caches.open(OFFLINE_META)
  await cache.put(entryPath(entry.composeId), await outboxResponse(entry))
  changed()
  return true
}

/** Puts `entry` in place of the one of its `composeId`, if the Outbox holds it still: one the user
 * deleted meanwhile, or the wipe took, stays gone. */
export async function amendOutbox(entry: OutboxEntry): Promise<void> {
  if ((await readOutboxEntry(entry.composeId)) !== null) {
    await putOutbox(entry)
  }
}

/** Takes the message `composeId` out of the Outbox. */
export async function removeOutbox(composeId: string): Promise<void> {
  if (!canKeep()) {
    return
  }
  const cache = await caches.open(OFFLINE_META)
  if (await cache.delete(entryPath(composeId))) {
    changed()
  }
}

// The Outbox as this page last read it, followed while anything shows it, and the message of it
// being sent (by this page or, as they said, another).
const NONE: OutboxEntry[] = []
let shown: OutboxEntry[] = NONE
let sending: string | null = null
const listeners = new Set<() => void>()
let channel: BroadcastChannel | null = null
let reading: Promise<void> | null = null
let again = false

/** Reads the Outbox again for what shows it, one read at a time. */
function reread(): void {
  if (listeners.size === 0) {
    return
  }
  if (reading !== null) {
    again = true
    return
  }
  reading = readOutbox()
    .catch(() => NONE)
    .then((entries) => {
      shown = entries.length === 0 ? NONE : entries
      for (const listener of listeners) {
        listener()
      }
    })
    .finally(() => {
      reading = null
      if (again) {
        again = false
        reread()
      }
    })
}

/** This page changed the Outbox: it and the other pages read it again. */
function changed(): void {
  channel?.postMessage('changed')
  reread()
}

function setSending(composeId: string | null): void {
  if (sending === composeId) {
    return
  }
  sending = composeId
  for (const listener of listeners) {
    listener()
  }
}

/** The message `composeId` is being sent from this page (null: none now): the pages say so. */
export function markSending(composeId: string | null): void {
  channel?.postMessage({ sending: composeId })
  setSending(composeId)
}

function heard(event: MessageEvent): void {
  const data: unknown = event.data
  if (typeof data === 'object' && data !== null && 'sending' in data) {
    setSending(typeof data.sending === 'string' ? data.sending : null)
    return
  }
  reread()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1 && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL)
    channel.addEventListener('message', heard)
  }
  reread()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      channel?.close()
      channel = null
    }
  }
}

/** The Outbox, oldest first, as the page last read it. */
export function useOutbox(): OutboxEntry[] {
  return useSyncExternalStore(subscribe, () => shown, () => NONE)
}

/** The message of the Outbox being sent now, or null: it can be neither edited nor deleted meanwhile. */
export function useOutboxSending(): string | null {
  return useSyncExternalStore(subscribe, () => sending, () => null)
}

/** For tests: nothing read, nothing followed. */
export function resetOutbox(): void {
  shown = NONE
  sending = null
  listeners.clear()
  channel?.close()
  channel = null
  reading = null
  again = false
}
