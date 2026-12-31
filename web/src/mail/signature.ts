import type { Account, Identity, IdentitySignatures, Signature } from '@/api/accounts.ts'

import { plainToHtml, type ComposeForm } from './compose-form.ts'
import { keepsWholeStyle, QUOTE_STYLE, SPACING } from './kept-style.ts'

/** The attribute of the block that holds the signature in a message's HTML, as the server keeps it. */
export const SIGNATURE_MARK = 'data-mailroom-signature'
/** What a signature follows in text: the usual delimiter line. */
const TEXT_MARK = '-- \n'

/** The account's default identity: the one marked so, else the first. */
export function defaultIdentity(identities: Identity[]): Identity | undefined {
  return identities.find((identity) => identity.default === true) ?? identities[0]
}

/** The address a message goes from: `from`, else the account's default. */
export function fromAddress(account: Account | undefined, from: string | null): string | null {
  return from ?? defaultIdentity(account?.identities ?? [])?.address ?? null
}

/** The signatures of the identity `address`. */
export function signaturesOf(all: IdentitySignatures[], address: string | null): Signature[] {
  return all.find((each) => each.address.toLowerCase() === address?.toLowerCase())?.signatures ?? []
}

/** The one a message starts with, `null` for none. */
export function defaultSignature(signatures: Signature[]): Signature | null {
  return signatures.find((signature) => signature.default) ?? null
}

/** What a body holds where the signature goes: one as it was put there, one the user `edited`, or nothing. */
export type HeldSignature = Signature | 'edited' | null

/** What `form`'s body holds, among the `signatures` of its address. */
export function heldSignature(signatures: Signature[], { html, text }: Pick<ComposeForm, 'html' | 'text'>): HeldSignature {
  if (html === null) {
    return textBlock(signatures, text)?.held ?? null
  }
  // Most bodies without one need no parsing.
  const block = html.includes(SIGNATURE_MARK) ? parsed(html).querySelector(`[${SIGNATURE_MARK}]`) : null
  if (block === null || words(block) === '') {
    return null
  }
  // The editor and the server may write the same markup differently.
  const same = signatures.filter((signature) => words(parsed(signature.html)) === words(block))
  return same.find((signature) => shape(parsed(signature.html)) === shape(block)) ?? same[0] ?? 'edited'
}

/** Its markup but for where its images are: a draft keeps them as parts of its own. */
function shape(element: Element): string {
  const copy = element.cloneNode(true) as Element
  for (const image of copy.querySelectorAll('img')) {
    image.removeAttribute('src')
  }
  return copy.innerHTML
}

/** What the rich editor holds as it is, with the attributes it keeps of each; it would drop the rest. */
const EDITABLE = new Map<string, string[]>([
  ...['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'STRIKE', 'UL', 'LI', 'HR', 'SPAN'].map((tag): [string, string[]] => [tag, []]),
  ['OL', ['start', 'type']],
  ['BLOCKQUOTE', ['type']],
  ['A', ['href', 'target', 'rel']],
])

/** The styles it keeps of each. */
const EDITABLE_STYLE = new Map([
  ...['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL'].map((tag): [string, RegExp] => [tag, SPACING]),
  ['BLOCKQUOTE', QUOTE_STYLE],
])

/** As *Settings* writes one: an image embedded in it. */
const EMBEDDED_IMAGE = ['src', 'alt', 'width']

/**
 * Whether the rich editor can hold the signature `html` without losing any of it; with `images`,
 * as in *Settings*, embedded ones too. Another (a table, colours) is kept and shown as it is,
 * never opened for editing.
 */
export function isEditable(html: string, images = false): boolean {
  return Array.from(parsed(html).querySelectorAll('*')).every((element) => {
    const kept = images && element.tagName === 'IMG' ? EMBEDDED_IMAGE : EDITABLE.get(element.tagName)
    const style = EDITABLE_STYLE.get(element.tagName)
    return (
      kept !== undefined &&
      element.getAttributeNames().every((name) => kept.includes(name) || (name === 'style' && style !== undefined && keepsWholeStyle(element, style)))
    )
  })
}

function parsed(html: string): Element {
  return new window.DOMParser().parseFromString(html, 'text/html').body
}

function words(element: Element): string {
  return element.textContent.replace(/\s+/g, ' ').trim()
}

/** The block a signature goes in, in the rich editor's HTML. */
function signatureBlock(html: string): string {
  return `<div ${SIGNATURE_MARK}="">${html}</div>`
}

/** A new message's HTML: room to write, or `body` as a link asked, then the signature, if there is one. */
export function newMessageHtml(signature: Signature | null, body = ''): string {
  if (signature === null) {
    return body
  }
  return `${body === '' ? plainToHtml('') : body}${signatureBlock(signature.html)}`
}

/** Where `block` stands whole in `text`, from a line's start to the end or a blank line; -1 if nowhere. */
function blockAt(text: string, block: string): number {
  for (let at = text.indexOf(block); at !== -1; at = text.indexOf(block, at + 1)) {
    if ((at === 0 || text[at - 1] === '\n') && /^(\n\n|\n?$)/.test(text.slice(at + block.length))) {
      return at
    }
  }
  return -1
}

/** Where `text` holds its signature, the delimiter line included, and which of `signatures` it is. */
interface TextBlock {
  at: number
  end: number
  held: Signature | 'edited'
}

function textBlock(signatures: Signature[], text: string): TextBlock | null {
  // The longest: another may be the start of it.
  for (const held of signatures.toSorted((one, other) => other.text.length - one.text.length)) {
    const at = blockAt(text, TEXT_MARK + held.text)
    if (at !== -1) {
      return { at, end: at + TEXT_MARK.length + held.text.length, held }
    }
  }
  // One of no known text ends at a blank line; a forwarded message has its own.
  const own = text.slice(0, forwardedAt(text) ?? text.length)
  const found = /(?<=^|\n)-- \n(?!\n|$)[^]*?(?=\n\n|\n?$)/.exec(own)
  return found === null ? null : { at: found.index, end: found.index + found[0].length, held: 'edited' }
}

/** Where the forwarded message starts, as the server writes one. */
function forwardedAt(text: string): number | null {
  return /^-{10} Forwarded message -{9}$/m.exec(text)?.index ?? null
}

/** Where the quote or the forwarded message a signature goes above starts, its attribution line included. */
function originalAt(text: string): number {
  const quoted = /^(?:[^\n>][^\n]*\n)?>/m.exec(text)?.index ?? text.length
  return Math.min(quoted, forwardedAt(text) ?? text.length)
}

/**
 * Plain text with `after` (`null` for none) in place of the signature it holds, known or edited;
 * with none there, `after` goes above the quote or the forwarded message, or with `atEnd` at the end.
 */
export function placeTextSignature(text: string, signatures: Signature[], after: Signature | null, atEnd: boolean): string {
  const block = textBlock(signatures, text)
  if (block !== null) {
    const [head, tail] = [text.slice(0, block.at), text.slice(block.end)]
    if (after !== null) {
      return `${head}${TEXT_MARK}${after.text}${tail}`
    }
    return head.endsWith('\n\n') ? `${head.slice(0, -2)}${tail}` : `${head}${tail.replace(/^\n\n/, '')}`
  }
  if (after === null) {
    return text
  }
  const at = atEnd ? text.length : originalAt(text)
  const below = text.slice(at)
  return `${text.slice(0, at).replace(/\n+$/, '')}\n\n${TEXT_MARK}${after.text}${below === '' ? '' : `\n\n${below}`}`
}

/** Plain text as the rich editor opens it, the signature it holds in its block. */
export function signedHtml(text: string, signatures: Signature[]): string {
  const block = textBlock(signatures, text)
  if (block === null) {
    return plainToHtml(text)
  }
  const html = block.held === 'edited' ? plainToHtml(text.slice(block.at + TEXT_MARK.length, block.end)) : block.held.html
  const tail = text.slice(block.end).replace(/^\n/, '')
  return `${plainToHtml(text.slice(0, block.at).replace(/\n$/, ''))}${signatureBlock(html)}${tail === '' ? '' : plainToHtml(tail)}`
}
