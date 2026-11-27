import { describe, expect, it } from 'vitest'

import type { Account } from '@/api/accounts.ts'

import { accept, completing, suggestions, type Completing, type FolderChoice } from './search-complete.ts'

function account(id: number, name: string, login: string): Account {
  return { id, name, login, display_name: name } as Account
}

const WORK = account(1, 'work', 'me@work.example')
const ACCOUNTS = [WORK]

/** The term at the caret, written `|` in `marked`. */
function at(marked: string, scope = true): { line: string; term: Completing | null } {
  const caret = marked.indexOf('|')
  const line = marked.replace('|', '')
  return { line, term: completing(line, caret, scope) }
}

const syntaxes = (term: Completing | null, folders: FolderChoice[] = []): string[] =>
  term === null ? [] : suggestions(term, ACCOUNTS, folders).map((each) => each.syntax)

describe('completion of the term at the caret', () => {
  it('reads the term from the last space outside quotes to the next one, its lead kept', () => {
    expect(at('invoice fr|om:ada').term).toEqual({ start: 8, end: 16, lead: '', key: null, typed: 'fr', scope: true })
    expect(at('-(su|').term).toMatchObject({ start: 0, end: 4, lead: '-(', key: null, typed: 'su' })
    expect(at('subject:"board m|eeting" x').term).toMatchObject({ start: 0, end: 23, key: 'subject', typed: 'board m' })
    expect(at('a |').term).toBeNull()
  })

  it('ends a term before the parentheses closing it, which a suggestion leaves in place', () => {
    const { line, term } = at('(from:ada OR is:un|))')
    expect(term).toMatchObject({ key: 'is', typed: 'un', end: line.length - 2 })
    const [unread] = term === null ? [] : suggestions(term, ACCOUNTS, [])
    expect(unread && term && accept(line, term, unread)).toEqual({ line: '(from:ada OR is:unread))', caret: line.length + 2 })
  })

  it('ends a term in a quote left open at the caret, the terms after it kept', () => {
    const { line, term } = at('subject:"bo| is:unread')
    expect(term).toMatchObject({ key: 'subject', end: 11 })
    expect(term && accept(line, term, { insert: 'subject:"board"', syntax: '', label: { text: '' }, done: true }).line).toBe(
      'subject:"board" is:unread',
    )
  })

  it('offers in: and account: only where the syntax takes them, and not while folders are chosen elsewhere', () => {
    expect(syntaxes(at('i|').term)).toEqual(['is:', 'in:'])
    expect(syntaxes(at('a OR i|').term)).toEqual(['is:'])
    expect(syntaxes(at('i| OR a').term)).toEqual(['is:'])
    expect(syntaxes(at('(a i|').term)).toEqual(['is:'])
    expect(syntaxes(at('-i|').term)).toEqual(['is:'])
    expect(syntaxes(at('(a) i|').term)).toEqual(['is:', 'in:'])
    expect(syntaxes(at('i|', false).term)).toEqual(['is:'])
    expect(syntaxes(at('a OR in:|').term)).toEqual([])
    expect(syntaxes(at('account:|', false).term)).toEqual([])
    expect(syntaxes(at('x account:w|').term)).toEqual(['account:work'])
  })

  it('offers no folder the syntax cannot write', () => {
    const folders = [
      { path: 'Archive', account: WORK },
      { path: 'Say "hi"', account: WORK },
    ]
    expect(syntaxes(at('in:|').term, folders)).toEqual(['in:Archive', 'in:*'])
  })

  it('offers OR only where it is the operator', () => {
    expect(syntaxes(at('a O|').term)).toEqual(['OR'])
    expect(syntaxes(at('-O|').term)).toEqual([])
  })
})
