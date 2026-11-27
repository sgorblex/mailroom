import type { Account } from '@/api/accounts.ts'

import { accountTerm, flagValues, takesScope, termFor } from './search-syntax.ts'

/** The keys completion offers, in the order the guide lists them. */
export const SEARCH_KEYS = ['from', 'to', 'subject', 'is', 'has', 'after', 'before', 'in', 'account'] as const
export type SearchKey = (typeof SEARCH_KEYS)[number]

/** Keys whose values completion offers. */
const VALUED = new Set<string>(['is', 'has', 'in', 'account'])
/** At most this many suggestions: typing narrows them. */
const MOST = 50

const SPACE = /[ \t\n\r\f\v]/
const KEYED = /^([A-Za-z_]+):(.*)$/s

/** The term the caret is in: where it starts and ends (outside quotes, as the syntax reads terms), and what precedes the caret. */
export interface Completing {
  start: number
  end: number
  /** `-` and `(` before the term, kept as they are. */
  lead: string
  /** The key being completed (`null` while the key itself is typed) and what of the term is typed. */
  key: string | null
  typed: string
  /** Whether `in:` and `account:` may go there (`takesScope`), and are not chosen elsewhere. */
  scope: boolean
}

/**
 * The term at `caret` in `line`, as far as completion reads it; `null` where nothing is typed yet.
 * It ends at the next space outside quotes, before the `)` that end it (a group's, kept), or at
 * the caret while a quote is open (the terms after it kept). `scope`: `false` when the search's
 * folders are chosen elsewhere (*Search in*), and `in:` and `account:` then never offered.
 */
export function completing(line: string, caret: number, scope = true): Completing | null {
  let start = 0
  let quoted = false
  for (let i = 0; i < caret; i += 1) {
    const char = line.charAt(i)
    if (char === '"') {
      quoted = !quoted
    } else if (!quoted && SPACE.test(char)) {
      start = i + 1
    }
  }
  let end = caret
  let open = quoted
  while (end < line.length && (open || !SPACE.test(line.charAt(end)))) {
    if (line.charAt(end) === '"') {
      open = !open
    }
    end += 1
  }
  if (open) {
    end = caret
  }
  while (end > caret && line.charAt(end - 1) === ')') {
    end -= 1
  }
  const head = line.slice(start, caret)
  const lead = /^[-(]*/.exec(head)?.[0] ?? ''
  const rest = head.slice(lead.length)
  if (rest === '') {
    return null
  }
  const at = { start, end, lead, scope: scope && lead === '' && takesScope(line, start, end) }
  const keyed = KEYED.exec(rest)
  if (keyed === null) {
    return { ...at, key: null, typed: rest }
  }
  return { ...at, key: (keyed[1] ?? '').toLowerCase(), typed: (keyed[2] ?? '').replaceAll('"', '') }
}

const SCOPE_KEYS: ReadonlySet<string> = new Set(['in', 'account'])

/** What the folders completion offers come from: each account's selectable paths. */
export interface FolderChoice {
  path: string
  account: Account
}

/** One suggestion: what the term becomes, the syntax shown, what it means (`label`, a key of the `mail` namespace or `text` as is), and whether a value is still to come. */
export interface Suggestion {
  insert: string
  syntax: string
  label: { key: string; options?: Record<string, string> } | { text: string }
  /** A whole term, a space after it; else a key, its value next. */
  done: boolean
}

const FLAG_LABELS: Record<string, string> = {
  'is:unread': 'search.unread',
  'is:read': 'search.read',
  'is:flagged': 'search.flagged',
  'is:handled': 'search.handled',
  'has:attachment': 'search.has_attachment',
}

/** The suggestions for the term `at`: keys while one is typed (and `OR`), the values of `is:`, `has:`, `in:` (from `folders`) and `account:`; `in:` and `account:` only where `at.scope` takes them. */
export function suggestions(at: Completing, accounts: Account[], folders: readonly FolderChoice[]): Suggestion[] {
  const { lead, key, typed } = at
  const wanted = typed.toLowerCase()
  if (key === null) {
    const offered = SEARCH_KEYS.filter((each) => each.startsWith(wanted) && (at.scope || !SCOPE_KEYS.has(each)))
    const keys: Suggestion[] = offered.map((each) => ({
      insert: `${lead}${each}:`,
      syntax: `${each}:`,
      label: { key: `search.help.keys.${each}` },
      done: false,
    }))
    // OR is an operator only alone: never after `-`.
    if (lead === '' && 'or'.startsWith(wanted) && typed !== 'OR') {
      keys.push({ insert: 'OR', syntax: 'OR', label: { key: 'search.help.keys.or' }, done: true })
    }
    return keys
  }
  if (!VALUED.has(key) || (SCOPE_KEYS.has(key) && !at.scope)) {
    return []
  }
  const found: Suggestion[] = []
  if (key === 'is' || key === 'has') {
    for (const value of flagValues(key)) {
      const syntax = `${key}:${value}`
      if (value.startsWith(wanted)) {
        found.push({ insert: lead + syntax, syntax, label: { key: FLAG_LABELS[syntax] ?? syntax }, done: true })
      }
    }
  } else if (key === 'in') {
    const seen = new Set<string>()
    const several = new Set(folders.map((folder) => folder.account.id)).size > 1
    for (const { path, account } of [...folders].sort((a, b) => a.path.localeCompare(b.path))) {
      // A double quote the syntax cannot write.
      if (seen.has(path) || path.includes('"') || !path.toLowerCase().includes(wanted)) {
        continue
      }
      seen.add(path)
      const syntax = termFor('folder', path) ?? `in:${path}`
      const named = path.toUpperCase() === 'INBOX' ? { key: 'search.folderInbox' } : { text: path }
      const others = folders.filter((folder) => folder.path === path).length
      found.push({
        insert: lead + syntax,
        syntax,
        label:
          several && others === 1 && 'text' in named
            ? { key: 'search.complete.folderOf', options: { folder: path, account: account.display_name } }
            : named,
        done: true,
      })
    }
    if ('*'.startsWith(wanted)) {
      found.push({ insert: `${lead}in:*`, syntax: 'in:*', label: { key: 'search.folderAll' }, done: true })
    }
  } else {
    for (const account of accounts) {
      const names = [account.name, account.login, account.display_name].filter((name): name is string => !!name)
      if (names.some((name) => name.toLowerCase().includes(wanted))) {
        const syntax = termFor('account', accountTerm(accounts, String(account.id))) ?? `account:${String(account.id)}`
        found.push({ insert: lead + syntax, syntax, label: { text: account.display_name }, done: true })
      }
    }
    if ('*'.startsWith(wanted)) {
      found.push({ insert: `${lead}account:*`, syntax: 'account:*', label: { key: 'search.accountAll' }, done: true })
    }
  }
  return found.slice(0, MOST)
}

/** `line` with the term `at` replaced by `chosen`, a space after a whole term, and where the caret goes. */
export function accept(line: string, at: Completing, chosen: Suggestion): { line: string; caret: number } {
  const after = line.slice(at.end)
  // A term done is followed by a space, but for a parenthesis closing its group: the caret goes past
  // the space, there before the parenthesis.
  const closes = after.startsWith(')')
  const space = chosen.done && !closes && !SPACE.test(after.charAt(0)) ? ' ' : ''
  const next = line.slice(0, at.start) + chosen.insert + space + after
  return { line: next, caret: at.start + chosen.insert.length + (chosen.done && !closes ? 1 : 0) }
}
