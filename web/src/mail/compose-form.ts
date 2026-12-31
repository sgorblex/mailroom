import type { AccountId } from '@/api/accounts.ts'
import type { KeptPart, KeptShownPart, MailAddress, MessagePart, ShownPart } from '@/api/mail.ts'

/** A file still to upload; it stops being one when a save lists it in `parts`. */
export interface TrayFile {
  kind: 'file'
  id: string
  file: File
}

/** A part kept from another message, or from the draft's own saved version. */
export type TrayPart = {
  kind: 'part'
  /** Its own for as long as the composer is open: a file keeps it as the part it is saved as. */
  id: string
  /** The name the next save gives it, instead of its own. */
  newName?: string
} & KeptPart

export type TrayItem = TrayFile | TrayPart

/** An image the HTML shows in place as `cid:<contentId>`: a file to upload, or a part kept. */
export type InlineItem = (TrayFile | TrayPart) & { contentId: string }

export interface ComposeForm {
  /** The account it goes from, which keeps the draft. */
  account: AccountId
  /** An identity's address; `null` for the account's default. */
  from: string | null
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  /** The body; in rich text, what the editor shows as text, which a save does not send. */
  text: string
  /** The body as HTML, its images as `cid:`; `null` in plain text. */
  html: string | null
  inline: InlineItem[]
  tray: TrayItem[]
  /** Asks whoever gets it for a read receipt. An Outbox entry kept before this existed has none. */
  asksReceipt?: boolean
}

export function isPart<T extends TrayItem>(item: T): item is T & TrayPart {
  return item.kind === 'part'
}

export function isFile<T extends TrayItem>(item: T): item is T & TrayFile {
  return item.kind === 'file'
}

export function trayPart(part: KeptPart): TrayPart {
  return { kind: 'part', id: `${part.ref}:${part.part}`, ...part }
}

export function inlinePart(part: KeptShownPart): InlineItem {
  return { kind: 'part', id: `${part.ref}:${part.part}`, contentId: part.content_id, ...part }
}

/** A Content-ID for an image added here: unique, and nothing a `cid:` URL would need to escape. */
export function newContentId(): string {
  return `${crypto.randomUUID()}@mailroom`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Plain text as the rich editor's HTML: a paragraph a line, with no space between them, as the editor writes lines. */
export function plainToHtml(text: string): string {
  return text
    .split('\n')
    .map((line) => `<p style="margin: 0px;">${line === '' ? '<br>' : escapeHtml(line)}</p>`)
    .join('')
}

const CID_SOURCE = /\bsrc="cid:([^"]+)"/g

/** The inline images `html` shows. */
export function shownImages(html: string | null, inline: InlineItem[]): InlineItem[] {
  if (html === null) {
    return []
  }
  const shown = new Set(Array.from(html.matchAll(CID_SOURCE), (match) => match[1]))
  return inline.filter((item) => shown.has(item.contentId))
}

/**
 * The inline images once a version showing `shown` is saved as `ref`: each is matched by its
 * Content-ID, which this client made unique, so an upload becomes the part it was saved as. A part
 * of an earlier version that this one did not show goes, since that version is gone with it, but for
 * an undo or a redo to bring back: one of `alive` (the forwarded message) stays, one of `added`,
 * the uploads made here, is a file to upload again.
 */
export function reconcileInline(
  current: InlineItem[],
  ref: string,
  shown: ShownPart[],
  alive: string | null,
  added: ReadonlyMap<string, InlineItem>,
): InlineItem[] {
  return current.flatMap((item) => {
    const part = shown.find((each) => each.content_id === item.contentId)
    if (part !== undefined) {
      return [inlinePart({ ...part, ref })]
    }
    return isPart(item) && item.ref !== ref && item.ref !== alive ? (added.get(item.contentId) ?? []) : [item]
  })
}

export function itemName(item: TrayItem): string {
  return isFile(item) ? item.file.name : (item.newName ?? item.name)
}

/** `item` under `name`: nothing is uploaded again for it. */
export function renamed<T extends TrayItem>(item: T, name: string): T {
  if (isFile(item)) {
    return { ...item, file: new File([item.file], name, { type: item.file.type, lastModified: item.file.lastModified }) }
  }
  return { ...item, newName: name }
}

/** As much of an attachment's name as the server takes, in characters. */
const MAX_FILE_NAME = 200

/**
 * The name `typed` gives `item`, without what would make it a path and cut before its extension;
 * `null` when that is none, or the one it has.
 */
export function newNameOf(item: TrayItem, typed: string): string | null {
  const name = Array.from(typed.trim().replace(/[/\\]/g, '-'))
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot < MAX_FILE_NAME ? name.slice(dot) : []
  const cut = name.length > MAX_FILE_NAME ? [...name.slice(0, MAX_FILE_NAME - extension.length), ...extension] : name
  const chosen = cut.join('')
  return /^\.*$/.test(chosen) || chosen === itemName(item) ? null : chosen
}

export function itemSize(item: TrayItem): number {
  return isFile(item) ? item.file.size : item.size
}

export function trayBytes(tray: TrayItem[]): number {
  return tray.reduce((total, item) => total + itemSize(item), 0)
}

/** Uploads in one save, as the server counts them. */
export const MAX_FILES = 10
const MIB = 2 ** 20

/** The limit adding `files` to what a save already carries (`items`) would break, if any. */
export function uploadProblem(items: TrayItem[], files: File[], maxMb: number): 'count' | 'size' | null {
  if (items.filter(isFile).length + files.length > MAX_FILES) {
    return 'count'
  }
  return trayBytes(items) + files.reduce((total, file) => total + file.size, 0) > maxMb * MIB ? 'size' : null
}

/** `parts` less the ones named by what `saved` held and the tray no longer does. */
function withoutNamed(parts: MessagePart[], saved: TrayItem[], now: Set<string>): MessagePart[] {
  const remaining = [...parts]
  for (const item of saved) {
    if (!now.has(item.id)) {
      const at = remaining.findIndex((part) => part.name === itemName(item))
      if (at !== -1) {
        remaining.splice(at, 1)
      }
    }
  }
  return remaining
}

/**
 * The tray once a version with `parts` is saved: its parts stand for everything that version
 * carried (`saved`). What the user removed meanwhile stays removed, what they renamed keeps that
 * name, and what they added stays, for the next save to carry.
 */
export function reconcileTray(current: TrayItem[], saved: TrayItem[], ref: string, parts: MessagePart[]): TrayItem[] {
  const now = new Map(current.map((item) => [item.id, item]))
  const then = new Set(saved.map((item) => item.id))
  // The server lists what was kept, then the uploads, so position tells parts apart: names repeat,
  // and it may have changed one.
  const sent = [...saved.filter(isPart), ...saved.filter(isFile)]
  const stored =
    sent.length === parts.length
      ? sent.flatMap((before, at) => {
          const [after, part] = [now.get(before.id), parts[at]]
          if (after === undefined || part === undefined) {
            return []
          }
          const kept = { ...trayPart({ ...part, ref }), id: before.id }
          return [itemName(after) === itemName(before) ? kept : renamed(kept, itemName(after))]
        })
      : withoutNamed(parts, saved, new Set(now.keys())).map((part) => trayPart({ ...part, ref }))
  return [...stored, ...current.filter((item) => !then.has(item.id))]
}

/**
 * The tray over a version with `parts` another save wrote: those, and the files still to upload. A
 * part the user renamed keeps that name where its own and its size tell which it is.
 */
export function adoptTray(current: TrayItem[], ref: string, parts: MessagePart[]): TrayItem[] {
  const alike = <T extends MessagePart>(among: T[], part: MessagePart): T[] =>
    among.filter((each) => each.name === part.name && each.size === part.size)
  const held = current.filter(isPart)
  const adopted = parts.map((part) => {
    const taken = trayPart({ ...part, ref })
    const [before, ...more] = alike(held, part)
    const same = before !== undefined && more.length === 0 && alike(parts, part).length === 1
    return same ? { ...taken, id: before.id, newName: before.newName } : taken
  })
  return [...adopted, ...current.filter(isFile)]
}

/** Nothing typed or attached: closing it leaves no draft behind. */
export function isBlank(form: ComposeForm): boolean {
  return (
    form.to.length + form.cc.length + form.bcc.length + form.tray.length + shownImages(form.html, form.inline).length === 0 &&
    form.subject === '' &&
    form.text === ''
  )
}
