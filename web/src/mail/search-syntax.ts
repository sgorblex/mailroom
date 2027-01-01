/**
 * The search syntax: one line such as `from:ada is:unread "board meeting"` as a search's criteria,
 * folder and account (`docs/requirements/mail-client.md`, *Search syntax*). The backend parses the
 * same grammar (`mailroom.mail.search_syntax`); both are held to `@/test/search-syntax-vectors.json`.
 */

export type SyntaxCode =
  | 'unterminated_quote'
  | 'empty_value'
  | 'bad_value'
  | 'bad_date'
  | 'conflict'
  | 'unbalanced_parens'
  | 'dangling_or'
  | 'empty_group'
  | 'scope_in_group'
  | 'too_complex'

/** Groups and negations inside one another, at most; as the backend's `MAX_DEPTH`. */
export const MAX_DEPTH = 8
/** Terms and operators of a line's groups, at most; as the backend's `MAX_NODES`. */
export const MAX_NODES = 50

/** A criterion a term of a group can set: every field but the scope's, and `tag`, which is always one of the groups (a line may give several). */
export type CriterionField = Exclude<SearchField, 'folder' | 'account' | 'where'> | 'tag'

/** What a term can set: a field, or a tag, which goes to the groups. */
export type TermField = SearchField | 'tag'

/** A tree of criteria, as the backend's `condition_json` writes it: a term (`{ from: 'ada' }`), or AND, OR, NOT of trees. */
export type SearchNode = { and: SearchNode[] } | { or: SearchNode[] } | { not: SearchNode } | Partial<Record<CriterionField, string | boolean>>

/** What a query asks for, named as `POST /search` names it; absent is not asked. `where`: its groups (OR, `-`, parentheses), which must match too. */
export interface ParsedSearch {
  from?: string
  to?: string
  subject?: string
  text?: string
  since?: string
  before?: string
  unread?: boolean
  flagged?: boolean
  has_attachment?: boolean
  handled?: boolean
  folder?: string
  account?: string
  where?: SearchNode
}

export type SearchField = keyof ParsedSearch

/** One term of a line, where it is (`start`, `end`), its key (lowercased) when the syntax knows it, its value unquoted. */
export interface Term {
  start: number
  end: number
  key: string | null
  value: string
}

/** A part of a line as it was read: a term, or a group (`(…)`, `-…`, terms side by side or joined by OR) and where it is. */
export type Part =
  | { kind: 'term'; term: Term; start: number; end: number }
  | { kind: 'and' | 'or'; parts: Part[]; start: number; end: number }
  | { kind: 'not' | 'group'; part: Part; start: number; end: number }

export type ParseResult = { ok: true; parsed: ParsedSearch } | { ok: false; code: SyntaxCode; key?: string }

const SPACE = new Set([' ', '\t', '\n', '\r', '\f', '\v'])
const KEY = /([A-Za-z_]+):/y
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const FIELD = { from: 'from', to: 'to', subject: 'subject', in: 'folder', account: 'account', tag: 'tag' } as const
const DATES = { after: 'since', before: 'before' } as const
const FLAGS = {
  is: {
    unread: ['unread', true],
    read: ['unread', false],
    flagged: ['flagged', true],
    handled: ['handled', true],
    to_sort: ['handled', true],
  },
  has: { attachment: ['has_attachment', true] },
} as const satisfies Record<string, Record<string, readonly [SearchField, boolean]>>
/** Values still read under their former name, which nothing offers. */
const FORMER: ReadonlySet<string> = new Set(['to_sort'])

type FieldKey = keyof typeof FIELD
type DateKey = keyof typeof DATES
type FlagKey = keyof typeof FLAGS

const isField = (key: string): key is FieldKey => Object.hasOwn(FIELD, key)
const isDate = (key: string): key is DateKey => Object.hasOwn(DATES, key)
const isFlag = (key: string): key is FlagKey => Object.hasOwn(FLAGS, key)

/** The keys of `is:` and `has:` a value names, in the order the syntax lists them. */
export function flagValues(key: string): string[] {
  return isFlag(key) ? Object.keys(FLAGS[key]).filter((name) => !FORMER.has(name)) : []
}

/** The value from `start` up to the next space outside quotes, its quotes dropped, where it ends and how many closing parentheses end it outside quotes; `null` when a quote is not closed. */
function value(line: string, start: number): [string, number, number] | null {
  let out = ''
  let closing = 0
  let i = start
  while (i < line.length && !SPACE.has(line.charAt(i))) {
    if (line.charAt(i) === '"') {
      const end = line.indexOf('"', i + 1)
      if (end < 0) {
        return null
      }
      out += line.slice(i + 1, end)
      closing = 0
      i = end + 1
    } else {
      closing = line.charAt(i) === ')' ? closing + 1 : 0
      out += line.charAt(i)
      i += 1
    }
  }
  return [out, i, closing]
}

type Token = { kind: '(' | ')' | 'OR' | '-'; start: number; end: number } | { kind: 'term'; term: Term; start: number; end: number }

/**
 * The line's tokens, and whether a quote is left open after them (none follows one), as the
 * backend's `_tokens`: `(` opens a group where a term starts; `)` ends one where a term ends,
 * while one is open (else it is the term's); `-` before a term or a group negates it; `OR` alone,
 * never after `-`, is the operator.
 */
function tokens(line: string): { tokens: Token[]; unterminated: boolean } {
  const out: Token[] = []
  let depth = 0
  let i = 0
  while (i < line.length) {
    const char = line.charAt(i)
    if (SPACE.has(char)) {
      i += 1
      continue
    }
    if (char === '(' || (char === ')' && depth > 0)) {
      out.push({ kind: char, start: i, end: i + 1 })
      depth += char === '(' ? 1 : -1
      i += 1
      continue
    }
    if (char === '-' && i + 1 < line.length && !SPACE.has(line.charAt(i + 1)) && line.charAt(i + 1) !== ')') {
      out.push({ kind: '-', start: i, end: i + 1 })
      i += 1
      continue
    }
    KEY.lastIndex = i
    const match = KEY.exec(line)
    const key = match?.[1]?.toLowerCase() ?? ''
    const known = match !== null && (isField(key) || isDate(key) || isFlag(key))
    const read = value(line, known ? KEY.lastIndex : i)
    if (read === null) {
      return { tokens: out, unterminated: true }
    }
    const [text, end, closing] = read
    const closed = Math.min(closing, depth)
    const bare = line.slice(i, end - closed)
    if (!known && bare === 'OR' && out.at(-1)?.kind !== '-') {
      out.push({ kind: 'OR', start: i, end: end - closed })
    } else {
      const term = { start: i, end: end - closed, key: known ? key : null, value: text.slice(0, text.length - closed) }
      out.push({ kind: 'term', term, start: term.start, end: term.end })
    }
    for (let at = end - closed; at < end; at += 1) {
      out.push({ kind: ')', start: at, end: at + 1 })
    }
    depth -= closed
    i = end
  }
  return { tokens: out, unterminated: false }
}

class Fault extends Error {
  readonly code: SyntaxCode

  constructor(code: SyntaxCode) {
    super(code)
    this.code = code
  }
}

const EMPTY: Part = { kind: 'and', parts: [], start: 0, end: 0 }

/** The tokens as parts, as Gmail reads them: AND of ORs of negated terms and groups (`-` binds tighter than `OR`, `OR` than terms side by side), as the backend's `_Parser`. */
function structure(list: Token[]): Part {
  let at = 0
  const peek = (): Token['kind'] | null => list[at]?.kind ?? null
  const ends = (kind: Token['kind'] | null): boolean => kind === null || kind === ')' || kind === 'OR'
  const span = (parts: Part[]): { start: number; end: number } => ({ start: parts[0]?.start ?? 0, end: parts.at(-1)?.end ?? 0 })

  function all(depth: number): Part {
    const items: Part[] = []
    while (peek() !== null && peek() !== ')') {
      items.push(any(depth))
    }
    const [first] = items
    if (items.length === 1 && first !== undefined) {
      return first
    }
    return items.length === 0 ? EMPTY : { kind: 'and', parts: items, ...span(items) }
  }

  function any(depth: number): Part {
    if (peek() === 'OR') {
      throw new Fault('dangling_or')
    }
    const branches = [one(depth)]
    while (peek() === 'OR') {
      at += 1
      if (ends(peek())) {
        throw new Fault('dangling_or')
      }
      branches.push(one(depth))
    }
    const [first] = branches
    return branches.length === 1 && first !== undefined ? first : { kind: 'or', parts: branches, ...span(branches) }
  }

  function one(depth: number): Part {
    const token = list[at]
    at += 1
    if (token === undefined) {
      throw new Fault('empty_group')
    }
    if (depth >= MAX_DEPTH && (token.kind === '-' || token.kind === '(')) {
      throw new Fault('too_complex')
    }
    if (token.kind === '-') {
      if (ends(peek())) {
        throw new Fault('empty_group')
      }
      const part = one(depth + 1)
      return { kind: 'not', part, start: token.start, end: part.end }
    }
    if (token.kind === '(') {
      const inner = all(depth + 1)
      const close = list[at]
      if (close?.kind !== ')') {
        throw new Fault('unbalanced_parens')
      }
      at += 1
      if (inner.kind === 'and' && inner.parts.length === 0) {
        throw new Fault('empty_group')
      }
      return { kind: 'group', part: inner, start: token.start, end: close.end }
    }
    if (token.kind === 'term') {
      return token
    }
    throw new Fault('unbalanced_parens')
  }

  const top = all(0)
  if (at < list.length) {
    throw new Fault('unbalanced_parens')
  }
  return top
}

/** The parts ANDed at the top of the line. */
function topParts(part: Part): Part[] {
  return part.kind === 'and' ? part.parts : [part]
}

function realDate(text: string): boolean {
  const match = DATE.exec(text)
  if (match === null) {
    return false
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  return year >= 1 && days !== undefined && day >= 1 && day <= days
}

type Meaning = { field: TermField; value: string | boolean } | { code: Exclude<SyntaxCode, 'conflict' | 'unterminated_quote'> }

/** What one term sets, or why it cannot. */
function meaning(term: Term): Meaning {
  const { key } = term
  if (key === null) {
    return { field: 'text', value: term.value }
  }
  if (term.value === '') {
    return { code: 'empty_value' }
  }
  if (isField(key)) {
    return { field: FIELD[key], value: term.value }
  }
  if (isDate(key)) {
    return realDate(term.value) ? { field: DATES[key], value: term.value } : { code: 'bad_date' }
  }
  if (isFlag(key)) {
    const flags: Record<string, readonly [SearchField, boolean]> = FLAGS[key]
    const flag = Object.hasOwn(flags, term.value.toLowerCase()) ? flags[term.value.toLowerCase()] : undefined
    return flag === undefined ? { code: 'bad_value' } : { field: flag[0], value: flag[1] }
  }
  return { field: 'text', value: term.value }
}

/** The criterion a term sets: `null` for one that sets none (`is:starred`, `from:`). */
export function termField(term: Term): TermField | null {
  const read = meaning(term)
  return 'field' in read ? read.field : null
}

/** The criteria a term's key names: the one it sets, else, for a term at fault, every one its key can set. */
function keyFields(term: Term): TermField[] {
  const field = termField(term)
  const { key } = term
  if (field !== null || key === null) {
    return field === null ? [] : [field]
  }
  if (isField(key)) {
    return [FIELD[key]]
  }
  if (isDate(key)) {
    return [DATES[key]]
  }
  if (!isFlag(key)) {
    return []
  }
  const flags: Record<string, readonly [SearchField, boolean]> = FLAGS[key]
  return Object.values(flags).map(([flag]) => flag)
}

/** What a line was read as: its tokens, its structure (`null` with its fault), whether a quote is left open. */
interface Read {
  tokens: Token[]
  unterminated: boolean
  top: Part | null
  fault: SyntaxCode | null
}

function reading(line: string): Read {
  const lexed = tokens(line)
  try {
    return { ...lexed, top: structure(lexed.tokens), fault: null }
  } catch (error) {
    if (error instanceof Fault) {
      return { ...lexed, top: null, fault: error.code }
    }
    throw error
  }
}

const isCriterion = (field: TermField): field is CriterionField => field !== 'folder' && field !== 'account' && field !== 'where'

/** A group as a tree, as the backend's `_condition`: an AND's words joined by one space into one text term; `null` for one that asks nothing. */
function condition(part: Part): SearchNode | null {
  if (part.kind === 'term') {
    const read = meaning(part.term)
    if ('code' in read) {
      throw new Fault(read.code)
    }
    if (!isCriterion(read.field)) {
      throw new Fault('scope_in_group')
    }
    return read.field === 'text' && read.value === '' ? null : { [read.field]: read.value }
  }
  if ('part' in part) {
    const inner = condition(part.part)
    if (part.kind === 'group') {
      return inner
    }
    if (inner === null) {
      throw new Fault('empty_group')
    }
    return 'not' in inner ? inner.not : { not: inner }
  }
  const terms: SearchNode[] = []
  const words: string[] = []
  let wordsAt = -1
  for (const child of part.parts) {
    const inner = condition(child)
    if (inner !== null && part.kind === 'and' && 'text' in inner && Object.keys(inner).length === 1) {
      if (wordsAt < 0) {
        wordsAt = terms.length
        terms.push(inner)
      }
      words.push(String(inner.text))
    } else if (inner === null && part.kind === 'or') {
      throw new Fault('empty_group')
    } else if (inner !== null) {
      if (part.kind === 'and' && 'and' in inner) {
        terms.push(...inner.and)
      } else if (part.kind === 'or' && 'or' in inner) {
        terms.push(...inner.or)
      } else {
        terms.push(inner)
      }
    }
  }
  if (words.length > 1) {
    terms[wordsAt] = { text: words.join(' ') }
  }
  const [first] = terms
  if (first === undefined) {
    return null
  }
  if (terms.length === 1) {
    return first
  }
  return part.kind === 'and' ? { and: terms } : { or: terms }
}

/** Its nodes, and how deep its operators go. */
function size(node: SearchNode): [number, number] {
  const inner = 'and' in node ? node.and : 'or' in node ? node.or : 'not' in node ? [node.not] : null
  if (inner === null) {
    return [1, 0]
  }
  const sizes = inner.map(size)
  return [1 + sizes.reduce((sum, [n]) => sum + n, 0), 1 + Math.max(...sizes.map(([, d]) => d))]
}

/** The terms ANDed at the top when the line's structure reads, else every term, for a form to edit. */
function flatTerms(found: Read): Term[] {
  if (found.top === null) {
    return found.tokens.flatMap((token) => (token.kind === 'term' ? [token.term] : []))
  }
  return topParts(found.top).flatMap((part) => (part.kind === 'term' ? [part.term] : []))
}

/** The line's terms ANDed at the top (every term when its structure does not read), and whether a quote is left open after them. */
export function terms(line: string): { terms: Term[]; unterminated: boolean } {
  const found = reading(line)
  return { terms: flatTerms(found), unterminated: found.unterminated }
}

/** The parts of the line ANDed at the top, each a chip of the search box: a term, or a group; every term when its structure does not read. */
export function parts(line: string): { parts: Part[]; unterminated: boolean } {
  const found = reading(line)
  const shown =
    found.top === null
      ? found.tokens.flatMap((token): Part[] => (token.kind === 'term' ? [token] : []))
      : found.top.kind === 'and' && found.top.parts.length === 0
        ? []
        : topParts(found.top)
  return { parts: shown, unterminated: found.unterminated }
}

/**
 * `line` as criteria, as the backend's `parse_search` reads it. Terms are separated by spaces;
 * `key:value` with a key of the syntax sets that criterion, any other term is text, the words
 * side by side joined by one space; `OR`, `-` and parentheses make groups (`where`), `-` binding tightest, then `OR`, then terms side by side, as in Gmail. Refused with
 * the backend's codes, in its order: a term at fault, a conflict at the top, a quote left open,
 * the structure's fault, a scope in a group, too complex.
 */
export function parseSearch(line: string): ParseResult {
  const found = reading(line)
  for (const token of found.tokens) {
    if (token.kind === 'term') {
      const meant = meaning(token.term)
      if ('code' in meant) {
        return { ok: false, code: meant.code, key: token.term.key ?? undefined }
      }
    }
  }
  const parsed: Record<string, string | boolean | SearchNode> = {}
  const words: string[] = []
  const groups: Part[] = []
  for (const part of found.top === null ? [] : topParts(found.top)) {
    if (part.kind !== 'term') {
      groups.push(part)
      continue
    }
    const meant = meaning(part.term)
    if ('code' in meant) {
      continue
    }
    if (meant.field === 'tag') {
      groups.push(part)
      continue
    }
    if (meant.field === 'text') {
      if (meant.value !== '') {
        words.push(String(meant.value))
      }
      continue
    }
    const before = parsed[meant.field]
    if (before !== undefined && before !== meant.value) {
      return { ok: false, code: 'conflict' }
    }
    parsed[meant.field] = meant.value
  }
  if (found.unterminated) {
    return { ok: false, code: 'unterminated_quote' }
  }
  if (found.fault !== null) {
    return { ok: false, code: found.fault }
  }
  let where: SearchNode | null
  try {
    where = condition({ kind: 'and', parts: groups, start: 0, end: 0 })
  } catch (error) {
    if (error instanceof Fault) {
      return { ok: false, code: error.code }
    }
    throw error
  }
  if (where !== null) {
    const [nodes, depth] = size(where)
    if (nodes > MAX_NODES || depth > MAX_DEPTH) {
      return { ok: false, code: 'too_complex' }
    }
    parsed['where'] = where
  }
  if (words.length > 0) {
    parsed['text'] = words.join(' ')
  }
  return { ok: true, parsed: parsed }
}

/** What `line` asks for read leniently, as a form shows it: the terms ANDed at the top, one at fault skipped, the last of two winning; `tag:` terms, which are groups, left out. */
export function readLeniently(line: string): ParsedSearch {
  const parsed: Record<string, string | boolean> = {}
  const words: string[] = []
  for (const term of terms(line).terms) {
    const meant = meaning(term)
    if ('code' in meant) {
      continue
    }
    if (meant.field === 'text') {
      if (meant.value !== '') {
        words.push(String(meant.value))
      }
    } else if (meant.field !== 'tag') {
      parsed[meant.field] = meant.value
    }
  }
  if (words.length > 0) {
    parsed['text'] = words.join(' ')
  }
  return parsed
}

/** The groups a search's `query` holds (`SearchQuery.query`); `undefined` for none, `null` for a line that does not read. */
export function groupsOf(query: string | undefined): SearchNode | undefined | null {
  if (query === undefined) {
    return undefined
  }
  const read = parseSearch(query)
  return read.ok ? read.parsed.where : null
}

/** Whether a tree asks for a body's text, which only the server's live search finds. */
export function asksText(node: SearchNode | undefined): boolean {
  if (node === undefined) {
    return false
  }
  if ('and' in node) {
    return node.and.some(asksText)
  }
  if ('or' in node) {
    return node.or.some(asksText)
  }
  if ('not' in node) {
    return asksText(node.not)
  }
  return 'text' in node
}

/** `value` as the syntax writes it: quoted when it holds a space, a colon or a parenthesis, is `OR`, starts with `-` or is nothing; a double quote, which it cannot hold, dropped. */
function quoted(text: string): string {
  const bare = text.replaceAll('"', '')
  return bare === '' || /[\s:()]/.test(bare) || bare === 'OR' || bare.startsWith('-') ? `"${bare}"` : bare
}

const KEY_OF: Partial<Record<TermField, string>> = {
  from: 'from',
  to: 'to',
  subject: 'subject',
  folder: 'in',
  account: 'account',
  since: 'after',
  before: 'before',
  tag: 'tag',
}

/** The term that sets `field` to `value`; `null` for no term (an empty value, a flag not set). */
export function termFor(field: Exclude<TermField, 'where'>, value: string | boolean | undefined): string | null {
  if (value === undefined || value === '' || value === false) {
    return field === 'unread' && value === false ? 'is:read' : null
  }
  if (field === 'text') {
    return String(value).split(/[ \t\n\r\f\v]+/).filter(Boolean).map(quoted).join(' ') || null
  }
  if (typeof value === 'boolean') {
    return field === 'has_attachment' ? 'has:attachment' : `is:${field}`
  }
  const key = KEY_OF[field]
  return key === undefined ? null : `${key}:${quoted(value)}`
}

/** Where a tree is written: beside the line's other terms (`top`), in an AND, an OR or after `-`. */
type Context = 'top' | 'and' | 'or' | 'not'

/** Whether a line keeps the tree among its groups without parentheses: an OR, a negation, a tag. */
const isGroup = (node: SearchNode): boolean => 'or' in node || 'not' in node || 'tag' in node

function written(node: SearchNode, context: Context): string {
  if ('not' in node) {
    return `-${written(node.not, 'not')}`
  }
  if ('and' in node) {
    const line = node.and.map((each) => written(each, 'and')).join(' ')
    // At the top, a term beside the others would be one of them: the AND stays a group; an OR's operand or a negation takes it whole.
    return context === 'not' || context === 'or' || (context === 'top' && !node.and.every(isGroup)) ? `(${line})` : line
  }
  if ('or' in node) {
    return `(${node.or.map((each) => written(each, 'or')).join(' OR ')})`
  }
  const [field, value] = Object.entries(node)[0] ?? ['text', '']
  const term = termFor(field as CriterionField, value) ?? ''
  // Words beside one another (one text term) are one operand only in parentheses.
  return (context === 'top' && !isGroup(node)) || (context !== 'and' && field === 'text' && term.includes(' ')) ? `(${term})` : term
}

/** A line that asks for `node` as groups, ANDed with any other terms and read back as the same tree. */
export function lineOfNode(node: SearchNode): string {
  return written(node, 'top')
}

/** A line that asks for `parsed`: its words first, then its terms, its groups, its scope. */
export function lineOf(parsed: ParsedSearch): string {
  const order = ['text', 'from', 'to', 'subject', 'unread', 'flagged', 'handled', 'has_attachment', 'since', 'before', 'where', 'folder', 'account'] as const
  return order
    .map((field) => (field === 'where' ? (parsed.where === undefined ? null : lineOfNode(parsed.where)) : termFor(field, parsed[field])))
    .filter((term) => term !== null && term !== '')
    .join(' ')
}

/** `line` without the spans of `cut`, each with the spaces after it. */
function without(line: string, cut: readonly { start: number; end: number }[]): string {
  let out = ''
  let at = 0
  for (const term of [...cut].sort((a, b) => a.start - b.start)) {
    out += line.slice(at, term.start)
    at = term.end
    while (at < line.length && SPACE.has(line.charAt(at))) {
      at += 1
    }
  }
  return (out + line.slice(at)).trimEnd()
}

/** `line` without `term`, or a part of it (a chip's group). */
export function withoutTerm(line: string, term: { start: number; end: number }): string {
  return without(line, [term])
}

/**
 * `line` with `field` set to `value` (unset for `null`, as `termFor` reads it): the first term
 * whose key names it (one at fault too) rewritten in place, the others dropped, else the term
 * added at the end (`OR` binding tighter, the line ANDs it whole). `null` when a quote left open
 * keeps the line from being read.
 */
export function withField(line: string, field: Exclude<SearchField, 'text' | 'where'>, value: string | boolean | undefined): string | null {
  const found = reading(line)
  if (found.unterminated) {
    return null
  }
  const setting = flatTerms(found).filter((term) => keyFields(term).includes(field))
  const next = termFor(field, value)
  const [first, ...rest] = setting
  if (first === undefined) {
    return next === null ? line.trimEnd() : appended(line, next)
  }
  const edited = next === null ? line : line.slice(0, first.start) + next + line.slice(first.end)
  const shift = next === null ? 0 : next.length - (first.end - first.start)
  const moved = rest.map((term) => ({ ...term, start: term.start + shift, end: term.end + shift }))
  return without(edited, next === null ? setting : moved)
}

/**
 * `line` ANDed with `addition` (a term, or a line of its own such as `a OR b`): written after it,
 * as `OR` binds tighter than terms side by side, each keeps its meaning (`a OR b` then `x` is
 * `(a OR b) x`); a quote `line` leaves open is closed first, so that it does not take `addition`
 * in, and a line ending in `OR`, which would take it as its operand, has it before instead.
 */
export function appended(line: string, addition: string): string {
  const added = addition.trim()
  let kept = line.trim()
  if (kept === '' || added === '') {
    return kept === '' ? added : kept
  }
  const lexed = tokens(kept)
  if (lexed.unterminated) {
    kept = `${kept}"`
  } else if (lexed.tokens.at(-1)?.kind === 'OR') {
    return `${added} ${kept}`
  }
  return `${kept} ${added}`
}

/**
 * Whether a scope term (`in:`, `account:`) at `start` to `end` of `line` stands where the syntax
 * takes one: ANDed at the top, not inside a group nor on either side of `OR` (a `-` right before
 * it is the caller's to see).
 */
export function takesScope(line: string, start: number, end: number): boolean {
  const before = tokens(line.slice(0, start)).tokens
  const open = before.reduce((depth, token) => depth + (token.kind === '(' ? 1 : token.kind === ')' ? -1 : 0), 0)
  const last = before.at(-1)?.kind
  const next = tokens(line.slice(end)).tokens[0]?.kind
  return open === 0 && last !== 'OR' && next !== 'OR'
}

/** What `account:` reads of an account: an account as the API lists it will do. Its own type, so
 * that the service worker, which searches offline with this grammar, takes in nothing of the API's. */
export interface NamedAccount {
  id: number
  name?: string | null
  login: string
}

export type AccountChoice = { ok: true; account: string } | { ok: false; code: 'unknown_account' | 'ambiguous_account' }

/** The account `account:` names, as the backend's `account_by_name` finds it: `*`, an id, else the one account whose name, else login, it is, ignoring case. */
export function namedAccount(accounts: NamedAccount[], written: string): AccountChoice {
  if (written === '*') {
    return { ok: true, account: '*' }
  }
  if (/^[0-9]+$/.test(written)) {
    return accounts.some((account) => String(account.id) === String(Number(written)))
      ? { ok: true, account: String(Number(written)) }
      : { ok: false, code: 'unknown_account' }
  }
  const wanted = written.toLowerCase()
  let found = accounts.filter((account) => account.name?.toLowerCase() === wanted)
  if (found.length === 0) {
    found = accounts.filter((account) => account.login.toLowerCase() === wanted)
  }
  const [only] = found
  if (found.length === 1 && only !== undefined) {
    return { ok: true, account: String(only.id) }
  }
  return { ok: false, code: found.length === 0 ? 'unknown_account' : 'ambiguous_account' }
}

/** How `account:` names an account: by its name, else its login, when that finds it alone; else by its id. */
export function accountTerm(accounts: NamedAccount[], id: string): string {
  if (id === '*') {
    return id
  }
  const account = accounts.find((each) => String(each.id) === id)
  for (const name of [account?.name, account?.login]) {
    if (name && !/^[0-9]+$/.test(name)) {
      const found = namedAccount(accounts, name)
      if (found.ok && found.account === id) {
        return name
      }
    }
  }
  return id
}
