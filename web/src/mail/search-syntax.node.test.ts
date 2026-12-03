import { describe, expect, it } from 'vitest'

import type { Account } from '@/api/accounts.ts'
import vectors from '@/test/search-syntax-vectors.json'

import {
  accountTerm,
  appended,
  asksText,
  groupsOf,
  lineOf,
  lineOfNode,
  namedAccount,
  parseSearch,
  parts,
  terms,
  withField,
  withoutTerm,
  type ParsedSearch,
  type SearchNode,
} from './search-syntax.ts'

function account(id: number, name: string | null, login: string): Account {
  return { id, name, login } as Account
}

const ACCOUNTS = [account(1, 'Work', 'me@work.example'), account(2, null, 'me@home.example'), account(3, 'Twin', 'a@x'), account(4, 'twin', 'b@x')]

describe('the search syntax', () => {
  const read = vectors.flatMap((vector) => ('parsed' in vector ? [[vector.input, vector.parsed] as const] : []))
  const refused = vectors.flatMap((vector) => ('error' in vector ? [[vector.input, vector.error] as const] : []))

  it.each(read)('reads %j as the backend does', (input, parsed) => {
    expect(parseSearch(input)).toEqual({ ok: true, parsed })
  })

  it.each(refused)('refuses %j as the backend does, with %s', (input, code) => {
    expect(parseSearch(input)).toMatchObject({ ok: false, code })
  })

  it('writes a search as a line that reads back the same', () => {
    const parsed: ParsedSearch = {
      text: 'report from:x',
      from: 'Ada Lovelace',
      subject: 'a"b',
      unread: false,
      handled: true,
      has_attachment: true,
      since: '2026-01-01',
      folder: 'Old Projects',
      account: '*',
    }
    const line = lineOf(parsed)
    expect(line).toBe('report "from:x" from:"Ada Lovelace" subject:ab is:read is:handled has:attachment after:2026-01-01 in:"Old Projects" account:*')
    expect(parseSearch(line)).toEqual({ ok: true, parsed: { ...parsed, subject: 'ab' } })
  })

  it('sets a criterion in place, drops its other terms and adds a new one at the end', () => {
    expect(withField('invoice from:ada is:read', 'from', 'Ada L')).toBe('invoice from:"Ada L" is:read')
    expect(withField('from:a invoice from:a', 'from', 'bob')).toBe('from:bob invoice')
    expect(withField('is:read invoice', 'unread', true)).toBe('is:unread invoice')
    expect(withField('invoice is:unread  more', 'unread', undefined)).toBe('invoice more')
    expect(withField('invoice', 'folder', 'INBOX')).toBe('invoice in:INBOX')
    expect(withField('', 'since', '2026-03-01')).toBe('after:2026-03-01')
    expect(withField('"open', 'from', 'ada')).toBeNull()
  })

  it('rewrites or drops a term at fault whose key names the criterion', () => {
    expect(withField('after:2026-13-01', 'since', '2026-03-01')).toBe('after:2026-03-01')
    expect(withField('invoice from:', 'from', 'ada')).toBe('invoice from:ada')
    expect(withField('is:starred invoice', 'flagged', true)).toBe('is:flagged invoice')
    expect(withField('invoice is:', 'unread', undefined)).toBe('invoice')
    expect(withField('has:pdf', 'has_attachment', true)).toBe('has:attachment')
  })

  it('drops a term with the spaces after it', () => {
    const line = 'from:ada  "board meeting" is:unread'
    const [from, words, unread] = terms(line).terms
    expect(from && withoutTerm(line, from)).toBe('"board meeting" is:unread')
    expect(words && withoutTerm(line, words)).toBe('from:ada  is:unread')
    expect(unread && withoutTerm(line, unread)).toBe('from:ada  "board meeting"')
  })

  it('writes groups as a line that reads back the same, quoting what would be an operator', () => {
    const parsed: ParsedSearch = {
      from: 'ada',
      text: 'OR -x',
      where: { and: [{ or: [{ subject: 'a b' }, { not: { text: 'c d' } }] }, { not: { unread: false } }] },
      folder: 'INBOX',
    }
    const line = lineOf(parsed)
    expect(line).toBe('"OR" "-x" from:ada (subject:"a b" OR -(c d)) -is:read in:INBOX')
    expect(parseSearch(line)).toEqual({ ok: true, parsed })
    expect(lineOfNode({ or: [{ to: 'a' }, { to: 'b' }] })).toBe('(to:a OR to:b)')
    // OR binds tighter than terms side by side: an AND, or several words, as its operand is in parentheses.
    const either: SearchNode = { or: [{ and: [{ from: 'a' }, { to: 'b' }] }, { text: 'c d' }, { not: { text: 'e' } }] }
    expect(lineOfNode(either)).toBe('((from:a to:b) OR (c d) OR -e)')
    expect(parseSearch(lineOfNode(either))).toEqual({ ok: true, parsed: { where: either } })
    // A term of the groups stays one of them, beside the line's own terms.
    for (const where of [{ from: 'a' }, { and: [{ from: 'a' }, { unread: true }] }] as const) {
      const line = lineOf({ from: 'b', where })
      expect(parseSearch(line)).toEqual({ ok: true, parsed: { from: 'b', where } })
    }
    expect(groupsOf('-from:a')).toEqual({ not: { from: 'a' } })
    expect(groupsOf('(a')).toBeNull()
    expect(groupsOf(undefined)).toBeUndefined()
  })

  it('reads the parts ANDed at the top, each group whole', () => {
    const line = 'from:ada (a OR b) -is:read'
    expect(parts(line).parts.map((part) => [part.kind, line.slice(part.start, part.end)])).toEqual([
      ['term', 'from:ada'],
      ['group', '(a OR b)'],
      ['not', '-is:read'],
    ])
    expect(parts('a OR b').parts.map((part) => part.kind)).toEqual(['or'])
    expect(parts('x a OR b').parts.map((part) => part.kind)).toEqual(['term', 'or'])
    // A line whose structure does not read shows its terms.
    expect(parts('(a b').parts.map((part) => part.kind)).toEqual(['term', 'term'])
    expect(terms('from:a (from:b OR to:c) is:read').terms.map((term) => term.value)).toEqual(['a', 'read'])
  })

  it('sets a criterion only at the top, ANDed with a line that is one OR as it is', () => {
    expect(withField('a OR b', 'folder', 'INBOX')).toBe('a OR b in:INBOX')
    expect(parseSearch('a OR b in:INBOX')).toEqual({ ok: true, parsed: { folder: 'INBOX', where: { or: [{ text: 'a' }, { text: 'b' }] } } })
    expect(withField('from:x (from:y OR to:z)', 'from', 'w')).toBe('from:w (from:y OR to:z)')
    expect(withField('(a OR b) in:INBOX', 'folder', undefined)).toBe('(a OR b)')
  })

  it('appends a term or a line so that it means both', () => {
    const cases: [string, string, string][] = [
      ['a OR b', 'x', 'a OR b x'],
      ['x', 'a OR b', 'x a OR b'],
      ['', 'in:INBOX', 'in:INBOX'],
      ['  ', 'from:ada OR from:bob', 'from:ada OR from:bob'],
      ['from:a OR from:b', 'in:INBOX', 'from:a OR from:b in:INBOX'],
      ['-(a OR b)', 'account:2', '-(a OR b) account:2'],
    ]
    for (const [line, addition, both] of cases) {
      expect(appended(line, addition)).toBe(both)
      // Each side's groups are ANDed whole: none takes a term of the other.
      const groups = [groupsOf(line || undefined), groupsOf(addition)].filter((each) => each !== undefined)
      expect(groupsOf(both)).toEqual(groups.length > 1 ? { and: groups } : groups[0])
    }
    // A quote left open is closed first; a line ending in OR keeps it dangling, not an operand.
    expect(appended('subject:"board', 'is:unread')).toBe('subject:"board" is:unread')
    expect(appended('a OR', 'x')).toBe('x a OR')
  })

  it('tells a tree that asks for words', () => {
    expect(asksText({ or: [{ from: 'a' }, { not: { text: 'b' } }] })).toBe(true)
    expect(asksText({ and: [{ from: 'a' }, { not: { unread: true } }] })).toBe(false)
    expect(asksText(undefined)).toBe(false)
  })

  it('finds the account account: names as the backend does', () => {
    expect(namedAccount(ACCOUNTS, '*')).toEqual({ ok: true, account: '*' })
    expect(namedAccount(ACCOUNTS, '2')).toEqual({ ok: true, account: '2' })
    expect(namedAccount(ACCOUNTS, 'WORK')).toEqual({ ok: true, account: '1' })
    expect(namedAccount(ACCOUNTS, 'me@home.example')).toEqual({ ok: true, account: '2' })
    expect(namedAccount(ACCOUNTS, '9')).toEqual({ ok: false, code: 'unknown_account' })
    expect(namedAccount(ACCOUNTS, 'nobody')).toEqual({ ok: false, code: 'unknown_account' })
    expect(namedAccount(ACCOUNTS, 'twin')).toEqual({ ok: false, code: 'ambiguous_account' })
  })

  it('names an account by its name, else its login, else its id', () => {
    expect(accountTerm(ACCOUNTS, '1')).toBe('Work')
    expect(accountTerm(ACCOUNTS, '2')).toBe('me@home.example')
    expect(accountTerm(ACCOUNTS, '3')).toBe('a@x')
    expect(accountTerm(ACCOUNTS, '*')).toBe('*')
  })
})
