import type { Signature } from '@/api/accounts.ts'

import type { ComposeForm } from './compose-form.ts'
import { placeTextSignature, SIGNATURE_MARK } from './signature.ts'
import { BLOCK_TAGS } from './spacing.ts'

/** What says something is attached, in English, Italian and German: whole words, in any case. */
const WORDS = [
  'attach(?:ed|ing|ments?)?',
  'enclosed',
  'allegat[oaie]|allego|alleghiamo|allegando|allegare',
  'anhang|anhänge|angehängte?[nrsm]?|anhängen|beigefügte?[nrsm]?|anbei|beiliegend(?:e[nrsm]?)?',
  // On its own it is as much a plant or an investment.
  '(?:in der|als) anlage',
]
const MENTION = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${WORDS.join('|')})(?![\\p{L}\\p{N}_])`, 'iu')

/** What mail clients put above the message forwarded, or answered without quoting it. */
const ORIGINAL = new RegExp(
  [
    String.raw`^[^\S\n]*-{5,}\s*(?:Forwarded message|Original message|Messaggio inoltrato|Messaggio originale|Weitergeleitete Nachricht|Ursprüngliche Nachricht)\s*-{5,}`,
    String.raw`^[^\S\n]*(?:Begin forwarded message|Inizio messaggio inoltrato|Anfang der weitergeleiteten Nachricht):`,
    String.raw`^[^\S\n]*(?:From|Da|Von):[^\n]*\n\s*(?:Sent|Date|Inviato|Data|Gesendet|Datum):[^\n]*\n\s*(?:To|Cc|Subject|A|Oggetto|An|Betreff):`,
  ].join('|'),
  'im',
)
/** Quoted lines, with the one that says whose they are. */
const QUOTED = /^(?:[^\n>][^\n]*\b(?:wrote|scritto|schrieb)\b[^\n]*:[^\S\n]*\n+)?(?:>[^\n]*(?:\n|$))+/gim

/** Stands for an image in the text read. */
const IMAGE = '\uFFFC'

/**
 * The word by which the message says something is attached when nothing is, `null` otherwise. Only
 * what the user wrote counts: not the message answered or forwarded, nor the signature (one of
 * `signatures`, or another set apart as one), nor a link's address. An image in their own text is
 * something sent, too.
 */
export function forgottenAttachment({ html, text, tray }: Pick<ComposeForm, 'html' | 'text' | 'tray'>, signatures: Signature[]): string | null {
  if (tray.length > 0) {
    return null
  }
  const own = html === null ? ownText(placeTextSignature(text, signatures, null, false)) : ownHtmlText(html)
  return own === null ? null : (MENTION.exec(own.normalize('NFC').replace(/\bhttps?:\/\/\S+/gi, ' '))?.[0] ?? null)
}

function ownText(text: string): string {
  return text.slice(0, ORIGINAL.exec(text)?.index ?? text.length).replace(QUOTED, '')
}

/** What the user wrote in `html`, a line a block; `null` when an image is among it. */
function ownHtmlText(html: string): string | null {
  const { body } = new window.DOMParser().parseFromString(html.replaceAll(IMAGE, ''), 'text/html')
  for (const signature of body.querySelectorAll(`[${SIGNATURE_MARK}]`)) {
    signature.remove()
  }
  for (const quote of body.querySelectorAll('blockquote')) {
    quote.replaceWith('\n> \n')
  }
  for (const image of body.querySelectorAll('img')) {
    image.replaceWith(IMAGE)
  }
  for (const line of body.querySelectorAll(`${BLOCK_TAGS}, br`)) {
    line.before('\n')
    line.after('\n')
  }
  const own = ownText(body.textContent)
  return own.includes(IMAGE) ? null : own
}
