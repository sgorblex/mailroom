import type { MailAddress } from '@/api/mail.ts'

import { parseRecipients, withRecipients } from './recipients.ts'

/** The composer's own limits on a typed subject and body. */
const MAX_SUBJECT = 998
const MAX_BODY = 100_000

/** What a `mailto:` link (RFC 6068) asks a new message to start with. */
export interface MailtoFields {
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  body: string
}

function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** The addresses of a field, each once and within the composer's limit; what is not one is left out. */
function addresses(list: MailAddress[], text: string): MailAddress[] {
  return withRecipients(list, parseRecipients(text).addresses).list
}

/**
 * Reads a `mailto:` link: the addresses before `?` and its `to`, `cc`, `bcc`, `subject` and `body`
 * fields. Any other field is ignored, as RFC 6068 has a client do with headers it does not trust:
 * a link from anywhere fills a message the user still reads and sends. `null` when it is not one.
 */
export function readMailto(url: string): MailtoFields | null {
  if (!/^mailto:/i.test(url)) {
    return null
  }
  const rest = url.slice('mailto:'.length)
  const mark = rest.indexOf('?')
  const path = mark === -1 ? rest : rest.slice(0, mark)
  const query = mark === -1 ? '' : rest.slice(mark + 1)
  const fields: MailtoFields = { to: addresses([], decoded(path) ?? ''), cc: [], bcc: [], subject: '', body: '' }
  for (const pair of query.split('&')) {
    const equals = pair.indexOf('=')
    const name = (equals === -1 ? pair : pair.slice(0, equals)).toLowerCase()
    const value = decoded(equals === -1 ? '' : pair.slice(equals + 1))
    if (value === null) {
      continue
    }
    if (name === 'to' || name === 'cc' || name === 'bcc') {
      fields[name] = addresses(fields[name], value)
    } else if (name === 'subject' && fields.subject === '') {
      fields.subject = value.replace(/[\r\n]+/g, ' ').slice(0, MAX_SUBJECT)
    } else if (name === 'body' && fields.body === '') {
      fields.body = value.replace(/\r\n?/g, '\n').slice(0, MAX_BODY)
    }
  }
  return fields
}
