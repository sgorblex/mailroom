import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { KEYWORDS_KEY } from '@/accounts/keywords.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'

await loadSettingsCode()

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

interface StoredAccount {
  id: number
  /** The account's own, as stored; `null` when it has none (then listed by its login). */
  name: string | null
  colour: string | null
  authserv_id: string | null
  login: string
  send_mode: string
  imap: { host: string; port: number; tls: string }
  smtp: { host: string; port: number; tls: string }
  identities: { address: string; name?: string | null; default?: boolean }[]
  auto_approve: string[]
  has_password: boolean
  run_filters?: boolean
  handled?: string
  handled_follows?: boolean
  sign_in?: 'google' | 'microsoft'
}

const WORK: StoredAccount = {
  id: 1,
  name: null,
  colour: null,
  authserv_id: null,
  login: 'work',
  send_mode: 'drafts',
  imap: { host: 'imap.example.org', port: 993, tls: 'implicit' },
  smtp: { host: 'smtp.example.org', port: 465, tls: 'implicit' },
  identities: [{ address: 'alice@example.org', name: 'Alice', default: true }],
  auto_approve: [],
  has_password: true,
  run_filters: false,
}

/** The buttons opening each part of an account's own page. */
const IDENTITY = (account: string): string => `Edit the name, colour and addresses of ${account}`
const SERVER = (account: string): string => `Edit the server and password of ${account}`

type Body = Record<string, unknown>

/** The account as listed: never the password. */
function withoutPassword(body: Body): Body {
  return Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'password'))
}

/** As the API lists it: the name as stored, and what to call it (its name, else its login). */
function listed(account: StoredAccount): StoredAccount & { display_name: string } {
  return { ...account, display_name: account.name ?? account.login }
}

const NAME_TAKEN = "Another account is already named 'Home'."

/**
 * Whether another of `accounts` than `id` has `name`, NFKC-normalised, trimmed and whatever its
 * case, as the API compares them; never when it is `stored`, the account's own name, kept.
 */
function nameTaken(
  accounts: StoredAccount[],
  id: number | undefined,
  name: unknown,
  stored: string | null = null,
): boolean {
  const key = (value: string): string => value.normalize('NFKC').trim().toLowerCase()
  return (
    typeof name === 'string' &&
    (stored === null || key(stored) !== key(name)) &&
    accounts.some((other) => other.id !== id && other.name !== null && key(other.name) === key(name))
  )
}

/** The API's refusal of a name another account has: 409, about the name field. */
function nameTakenResponse(): Response {
  const issues = [{ path: ['name'], message: NAME_TAKEN }]
  return json(409, { detail: { code: 'account_name_taken', message: NAME_TAKEN, issues } })
}

/** What the fake autoconfig route answers for an address; none means nothing found. */
type Autoconfig = (address: string) => Response | Promise<Response>

const NOTHING_FOUND: Autoconfig = (address) =>
  json(200, { domain: address.slice(address.indexOf('@') + 1), suggestion: null })

/** A rule set whose meaning follows what an account keeps Handled as. */
interface HandledRuleSet {
  id: number
  account_id: number | 'all'
  name: string
  enabled: boolean
}

/** What the fake quota route answers for an account; by default, that the server reports none. */
type QuotaAnswer = (account: StoredAccount) => Response

const NO_QUOTA: QuotaAnswer = (account) => json(200, { account_id: account.id, storage: null, messages: null })

/**
 * A fake accounts API holding `initial`: it numbers a new account itself, never reusing an id,
 * refuses a login without an `@` as a duplicate, as mailroom-core refuses one, and refuses a name
 * another account has, as the API does.
 */
function stubApi(
  initial: StoredAccount[] = [WORK],
  autoconfig: Autoconfig = NOTHING_FOUND,
  quota: QuotaAnswer = NO_QUOTA,
  handled: {
    ruleSets?: HandledRuleSet[]
    next?: HandledRuleSet[]
    kinds?: string[]
    following?: string
    /** What a new list changes: the accounts following it, and the rule sets. */
    plan?: { accounts: { account_id: number; mark: string; next: string | null }[]; rule_sets: HandledRuleSet[] }
  } = {},
): ReturnType<typeof vi.fn> {
  let accounts = initial.map((account) => ({ ...account }))
  let ruleSets = handled.ruleSets ?? []
  const nextRuleSets = handled.next
  let lastId = Math.max(0, ...initial.map((account) => account.id))
  let handledOrder = ['keyword:$MailroomHandled', 'label:Handled', 'star']
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body == null ? {} : (JSON.parse(init.body as string) as Body)
    if (path.startsWith('/api/v1/accounts/autoconfig?') && method === 'GET') {
      return Promise.resolve(autoconfig(new URLSearchParams(path.split('?')[1]).get('address') ?? ''))
    }
    if (path === '/api/v1/accounts' && method === 'GET') {
      return Promise.resolve(json(200, accounts.map(listed)))
    }
    if (path === '/api/v1/accounts' && method === 'POST') {
      if (!(body['login'] as string).includes('@')) {
        const issues = [{ path: ['login'], message: `duplicate login "${body['login'] as string}"` }]
        return Promise.resolve(
          json(400, { detail: { code: 'invalid_account', message: 'login: …', issues } }),
        )
      }
      if (nameTaken(accounts, undefined, body['name'])) {
        return Promise.resolve(nameTakenResponse())
      }
      const fields = withoutPassword(body)
      lastId += 1
      const created = { ...fields, id: lastId, has_password: true, run_filters: false } as unknown as StoredAccount
      accounts = [...accounts, created]
      return Promise.resolve(json(201, listed(created)))
    }
    if (path === '/api/v1/accounts/handled-order' && method === 'GET') {
      return Promise.resolve(json(200, { order: handledOrder, accounts: [], rule_sets: [] }))
    }
    if (path === '/api/v1/accounts/handled-order/plan' && method === 'POST') {
      return Promise.resolve(json(200, { order: body['order'], accounts: [], rule_sets: [], ...handled.plan }))
    }
    if (path === '/api/v1/accounts/handled-order' && method === 'PUT') {
      const needed = handled.plan?.rule_sets ?? []
      if (!needed.every((ruleSet) => (body['rule_sets'] as number[]).includes(ruleSet.id))) {
        return Promise.resolve(json(409, { detail: { code: 'handled_rule_sets', message: 'Check again.' } }))
      }
      handledOrder = body['order'] as string[]
      return Promise.resolve(json(200, { order: handledOrder, accounts: [], rule_sets: [] }))
    }
    const match = /^\/api\/v1\/accounts\/([^/]+)(\/.*)?$/.exec(path)
    const id = Number(match?.[1])
    const rest = match?.[2] ?? ''
    const account = accounts.find((candidate) => candidate.id === id)
    if (account === undefined) {
      return Promise.resolve(json(404, { detail: 'No such account' }))
    }
    if (rest === '' && method === 'PUT') {
      if (nameTaken(accounts, id, body['name'], account.name)) {
        return Promise.resolve(nameTakenResponse())
      }
      const fields = withoutPassword(body)
      const changed = { ...account, ...fields }
      accounts = accounts.map((candidate) => (candidate.id === id ? changed : candidate))
      return Promise.resolve(json(200, listed(changed)))
    }
    if (rest === '' && method === 'DELETE') {
      accounts = accounts.filter((candidate) => candidate.id !== id)
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (rest === '/test' && method === 'POST') {
      return Promise.resolve(
        json(200, account.login.startsWith('bob')
          ? { ok: false, code: 'auth_failed', message: 'The mail server rejected the login for this account.' }
          : account.login.startsWith('carol')
            ? {
                ok: false,
                code: 'unreachable',
                message: 'The mail server for this account could not be reached. Its TLS certificate did not verify.',
              }
            : { ok: true, code: null, message: null }),
      )
    }
    if (rest === '/quota' && method === 'GET') {
      return Promise.resolve(quota(account))
    }
    if (rest === '/handled' && method === 'GET') {
      return Promise.resolve(json(200, {
          mark: account.handled ?? 'star',
          follows: account.handled_follows ?? false,
          following: handled.following ?? null,
          kinds: handled.kinds ?? null,
          rule_sets: ruleSets,
        }))
    }
    if (rest === '/handled' && method === 'PUT') {
      const mark = (body['mark'] as string | null) ?? handled.following ?? 'star'
      account.handled_follows = body['mark'] === null
      if (mark.startsWith('label:')) {
        return Promise.resolve(json(400, { detail: { code: 'handled_unsupported', message: 'No labels.' } }))
      }
      if (mark.includes(' ')) {
        return Promise.resolve(json(400, { detail: { code: 'invalid_argument', message: 'A keyword is…' } }))
      }
      const confirmed = body['rule_sets'] as number[]
      const latest = nextRuleSets ?? ruleSets
      if (!latest.every((ruleSet) => confirmed.includes(ruleSet.id))) {
        ruleSets = latest
        return Promise.resolve(json(409, { detail: { code: 'handled_rule_sets', message: 'Check again.' } }))
      }
      account.handled = mark
      return Promise.resolve(
        json(200, { mark, follows: account.handled_follows, following: handled.following ?? null, kinds: handled.kinds ?? null, rule_sets: ruleSets }),
      )
    }
    if (rest === '/filter-settings' && method === 'PUT') {
      account.run_filters = body['run_filters'] as boolean
      return Promise.resolve(json(200, { run_filters: account.run_filters }))
    }
    return Promise.resolve(json(404, { detail: 'Not Found' }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** The body of the last `method` request to `path`. */
function sent(fetchMock: ReturnType<typeof vi.fn>, method: string, path: string): Body {
  const call = fetchMock.mock.calls.findLast(
    ([callPath, init]) => callPath === path && (init as RequestInit | undefined)?.method === method,
  )
  if (call === undefined) {
    throw new Error(`no ${method} ${path}`)
  }
  return JSON.parse((call[1] as RequestInit).body as string) as Body
}

const SUGGESTION = {
  source: 'ispdb',
  origin: 'https://autoconfig.thunderbird.net/v1.1/home.example',
  provider: null,
  supported: true,
  note: null,
  login: 'local_part',
  imap: { host: 'mail.home.example', port: 143, tls: 'starttls', outside_domain: false },
  smtp: { host: 'mail.home.example', port: 587, tls: 'starttls', outside_domain: false },
  authserv_id: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Accounts settings', () => {
  it('passes axe, listing an account and adding one', async () => {
    stubApi([WORK])
    renderSettings('/settings/accounts')
    const list = await screen.findByRole('list', { name: 'Mail accounts' })
    await expectNoAxeViolations()
    await userEvent.click(screen.getByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    await expectNoAxeViolations()
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }))

    // An account opens its own settings.
    await userEvent.click(within(list).getByRole('link', { name: /work/ }))
    expect(await screen.findByRole('heading', { name: 'work', level: 2 })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: IDENTITY('work') })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it("lays the account's page out as the mockup: a breadcrumb, its name, then a row per setting", async () => {
    stubApi()
    renderSettings('/settings/accounts/1')

    await screen.findByRole('region', { name: 'Mailbox usage' })
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByRole('link', { name: 'Accounts' })).toHaveAttribute('href', '/settings/accounts')
    expect(within(crumbs).getByText('work').closest('li')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: 'work', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Name, colour and addresses',
      'Signatures',
      'Server and password',
      'Run filters',
      'Handled mark',
      'Indexed folders',
      'Vacation reply',
      'Mailbox usage',
    ])
    // Each its own region, found by its section's anchor.
    for (const id of ['account-identity', 'signatures', 'account-server', 'account-run-filters', 'account-handled', 'index', 'vacation', 'account-quota']) {
      expect(document.getElementById(id)?.querySelector('section[aria-labelledby]')).not.toBeNull()
    }
    expect(within(screen.getByRole('region', { name: 'Name, colour and addresses' })).getByText('1 address')).toBeInTheDocument()
  })

  it('opens an editor below its row from Edit, and still asks before leaving it unsaved once folded', async () => {
    stubApi()
    const router = renderSettings('/settings/accounts/1')

    const edit = await screen.findByRole('button', { name: IDENTITY('work') })
    expect(edit).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('form', { name: 'Edit work' })).not.toBeInTheDocument()
    await userEvent.click(edit)
    expect(edit).toHaveAttribute('aria-expanded', 'true')
    const form = screen.getByRole('form', { name: 'Edit work' })
    expect(document.getElementById(edit.getAttribute('aria-controls') ?? '')).toContainElement(form)
    expect(within(screen.getByRole('region', { name: 'Name, colour and addresses' })).getByRole('form')).toBe(form)
    await userEvent.type(within(form).getByLabelText('Account name'), 'Work mail')

    // Asked while open...
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Accounts' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Stay' }))
    // ...and folded: the editor stays on the page, hidden, with what was typed.
    await userEvent.click(edit)
    expect(edit).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('form', { name: 'Edit work' })).not.toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Accounts' }))
    expect(await screen.findByRole('dialog', { name: 'Leave without saving?' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Stay' }))
    await userEvent.click(edit)
    expect(within(screen.getByRole('form', { name: 'Edit work' })).getByLabelText('Account name')).toHaveValue('Work mail')
    expect(router.state.location.pathname).toBe('/settings/accounts/1')

    // Cancel drops it, and the focus goes back to Edit.
    await userEvent.click(within(screen.getByRole('form', { name: 'Edit work' })).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Edit work' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(edit).toHaveFocus()
    })
  })

  it('opens an account from the menu, and says when it is not one of the user\'s', async () => {
    stubApi([WORK, { ...WORK, id: 2, name: 'Home', login: 'home@example.org' }])
    const router = renderSettings('/settings/accounts/9')
    expect(await screen.findByText('This account is not one of yours, or was removed.')).toBeInTheDocument()
    const menu = screen.getByRole('list', { name: 'Accounts' })
    await userEvent.click(within(menu).getByRole('link', { name: 'Home' }))
    expect(await screen.findByRole('heading', { name: 'Home', level: 2 })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/accounts/2')
    expect(within(menu).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    // The category leads to the page above this one.
    const settingsMenu = screen.getByRole('navigation', { name: 'Settings menu' })
    expect(within(settingsMenu).getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current', 'true')
  })

  it("shows each account's own settings when going from one account's page to another's", async () => {
    stubApi([WORK, { ...WORK, id: 2, name: 'Home', login: 'home@example.org', run_filters: true }])
    renderSettings('/settings/accounts/1')
    expect(await screen.findByRole('switch', { name: 'Run filters on work' })).not.toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Test the login of work' }))
    expect(await screen.findByText('The login works.')).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('list', { name: 'Accounts' })).getByRole('link', { name: 'Home' }))
    expect(await screen.findByRole('switch', { name: 'Run filters on Home' })).toBeChecked()
    // Nothing of the other account's page is left on this one.
    expect(screen.queryByText('The login works.')).not.toBeInTheDocument()
  })

  it('keeps Handled as something else, naming first the rule sets that changes the meaning of', async () => {
    const first = { id: 7, account_id: 1, name: 'Sorting', enabled: true }
    const every = { id: 8, account_id: 'all' as const, name: 'Everywhere', enabled: false }
    const fetchMock = stubApi([WORK], NOTHING_FOUND, NO_QUOTA, { ruleSets: [first], next: [first, every] })
    renderSettings('/settings/accounts/1')

    expect(await screen.findByText('Handled is the star.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change what work keeps Handled as' }))
    const form = screen.getByRole('form', { name: 'What work keeps Handled as' })
    const save = within(form).getByRole('button', { name: 'Save' })
    expect(within(form).getByLabelText('Star')).toBeChecked()
    expect(within(form).getByLabelText('Star')).toHaveFocus()
    expect(within(form).queryByText('Sorting')).not.toBeInTheDocument()
    await userEvent.click(within(form).getByRole('radio', { name: 'Keyword' }))
    expect(await within(form).findByText('Sorting')).toBeInTheDocument()
    await expectNoAxeViolations()
    const name = within(form).getByRole('textbox', { name: 'Keyword' })
    expect(name).toHaveValue('$MailroomHandled')
    await userEvent.clear(name)
    await userEvent.type(name, 'Done')

    // One was added meanwhile: shown, before it is saved.
    await userEvent.click(save)
    expect(await within(form).findByRole('alert')).toHaveTextContent('The rule sets changed meanwhile')
    expect(await within(form).findByText('Everywhere (all accounts)')).toBeInTheDocument()
    await userEvent.click(save)
    expect(await screen.findByText('Handled is the keyword Done.')).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1/handled')).toEqual({ mark: 'keyword:Done', rule_sets: [7, 8] })
  })

  it('says why Handled cannot be kept so, and leaves it on Cancel', async () => {
    stubApi([{ ...WORK, handled: 'keyword:$MailroomSort' }])
    renderSettings('/settings/accounts/1')

    expect(await screen.findByText('Handled is the keyword $MailroomSort.')).toBeInTheDocument()
    const change = screen.getByRole('button', { name: 'Change what work keeps Handled as' })
    await userEvent.click(change)
    const form = screen.getByRole('form', { name: 'What work keeps Handled as' })
    await userEvent.click(within(form).getByRole('radio', { name: 'Gmail label' }))
    expect(within(form).getByRole('textbox', { name: 'Label' })).toHaveValue('Handled')
    expect(await within(form).findByText('No rule set uses Handled on this account.')).toBeInTheDocument()
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      "This account's mail server cannot keep Handled that way.",
    )
    await userEvent.click(within(form).getByRole('radio', { name: 'Keyword' }))
    const name = within(form).getByRole('textbox', { name: 'Keyword' })
    expect(name).toHaveValue('$MailroomSort')
    await userEvent.type(name, ' two')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('That name cannot be used')
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Handled is the keyword $MailroomSort.')).toBeInTheDocument()
  })

  it('offers only what the server can keep Handled as, saying why', async () => {
    stubApi([WORK], NOTHING_FOUND, NO_QUOTA, { kinds: ['star', 'keyword'] })
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Change what work keeps Handled as' }))
    const form = screen.getByRole('form', { name: 'What work keeps Handled as' })
    const label = within(form).getByRole('radio', { name: 'Gmail label' })
    await waitFor(() => {
      expect(label).toBeDisabled()
    })
    expect(label).toHaveAccessibleDescription('Only Gmail keeps labels.')
    expect(within(form).getByRole('radio', { name: 'Keyword' })).toBeEnabled()
    expect(within(form).getByRole('radio', { name: 'Star' })).toBeChecked()
    await expectNoAxeViolations()
  })

  it('follows the list of Handled marks again, saying what it gives the account', async () => {
    const fetchMock = stubApi([{ ...WORK, handled: 'star' }], NOTHING_FOUND, NO_QUOTA, { following: 'keyword:$MailroomHandled' })
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Change what work keeps Handled as' }))
    const form = screen.getByRole('form', { name: 'What work keeps Handled as' })
    expect(within(form).getByRole('radio', { name: 'Star' })).toBeChecked()
    const list = within(form).getByRole('radio', { name: 'Follow your list' })
    expect(await within(form).findByText('Your list gives it: Handled is the keyword $MailroomHandled.')).toBeInTheDocument()
    await userEvent.click(list)
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Handled is the keyword $MailroomHandled. (from your list)')).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1/handled')).toEqual({ mark: null, rule_sets: [] })
  })

  it('orders the list of Handled marks, naming first the accounts and rule sets it changes', async () => {
    const sorting = { id: 7, account_id: 1, name: 'Sorting', enabled: true }
    const plan = { accounts: [{ account_id: 1, mark: 'keyword:$MailroomHandled', next: 'star' }], rule_sets: [sorting] }
    const fetchMock = stubApi([WORK], NOTHING_FOUND, NO_QUOTA, { plan })
    renderSettings('/settings/accounts')

    expect(await screen.findByText('Keyword $MailroomHandled → Gmail label Handled → Star', { selector: 'p' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change' }))
    const form = screen.getByRole('form', { name: 'Your list of Handled marks' })
    const keywordUp = within(form).getByRole('button', { name: 'Move Keyword up' })
    expect(keywordUp).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(keywordUp)
    const starUp = within(form).getByRole('button', { name: 'Move Star up' })
    await userEvent.click(starUp)
    await userEvent.click(starUp)
    // At the top: still focused, and pressing it again changes nothing.
    await userEvent.click(starUp)
    expect(starUp).toHaveFocus()
    const save = within(form).getByRole('button', { name: 'Save' })
    await userEvent.click(save)
    expect(await within(form).findByRole('status')).toHaveTextContent('work: Keyword $MailroomHandled becomes Star')
    expect(within(form).getByText('Sorting')).toBeInTheDocument()
    await expectNoAxeViolations()
    await userEvent.click(save)
    expect(await screen.findByText('Star → Keyword $MailroomHandled → Gmail label Handled', { selector: 'p' })).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/handled-order')).toEqual({
      order: ['star', 'keyword:$MailroomHandled', 'label:Handled'],
      rule_sets: [7],
    })
  })

  it('says when there are no accounts yet', async () => {
    stubApi([])
    renderSettings('/settings/accounts')
    expect(await within(await screen.findByRole('region', { name: 'Mail accounts' })).findByText('No accounts yet.')).toBeInTheDocument()
  })

  it('adds an account, showing what mailroom-core refused next to its field', async () => {
    const fetchMock = stubApi([])
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    // The server numbers the account: no id to choose.
    expect(within(form).queryByLabelText(/\bid\b/i)).not.toBeInTheDocument()
    // It starts from the address alone.
    expect(within(form).queryByLabelText('Login')).not.toBeInTheDocument()
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    expect(within(form).getByLabelText('Login')).toHaveFocus()
    await userEvent.type(within(form).getByLabelText('Login'), 'me')
    await userEvent.type(within(form).getByLabelText('Password'), 'mailbox secret')
    await userEvent.type(within(form).getByLabelText('IMAP server'), 'imap.home.example')
    await userEvent.type(within(form).getByLabelText('SMTP server'), 'smtp.home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Add account' }))

    expect(await within(form).findByRole('alert')).toHaveTextContent('Check the highlighted fields.')
    const login = within(form).getByLabelText('Login')
    expect(login).toHaveAttribute('aria-invalid', 'true')
    expect(login).toHaveAccessibleDescription(expect.stringContaining('duplicate login "me"'))

    await userEvent.type(login, '@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Add account' }))
    const list = await screen.findByRole('list', { name: 'Mail accounts' })
    // Unnamed, it goes by its login.
    expect(within(list).getByText('me@home.example')).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Add an account' })).not.toBeInTheDocument()

    expect(sent(fetchMock, 'POST', '/api/v1/accounts')).toEqual({
      name: null,
      colour: null,
      authserv_id: null,
      login: 'me@home.example',
      password: 'mailbox secret',
      send_mode: 'drafts',
      imap: { host: 'imap.home.example', port: 993, tls: 'implicit' },
      smtp: { host: 'smtp.home.example', port: 465, tls: 'implicit' },
      identities: [{ address: 'me@home.example', name: null }],
      auto_approve: [],
    })
  })

  it('fills the servers and login from the settings found, saying where they came from', async () => {
    const fetchMock = stubApi([], () => json(200, { domain: 'home.example', suggestion: SUGGESTION }))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    // Enter in the address field looks it up.
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example{Enter}')

    expect(await within(form).findByRole('status')).toHaveTextContent(
      "Settings from Thunderbird's provider database (https://autoconfig.thunderbird.net/v1.1/home.example). " +
        'Check them before adding the account.',
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/accounts/autoconfig?address=me%40home.example',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(within(form).getByLabelText('Login')).toHaveValue('me')
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('mail.home.example')
    expect(within(form).getByLabelText('IMAP port')).toHaveValue(143)
    expect(within(form).getByLabelText('IMAP security')).toHaveDisplayValue('STARTTLS')
    expect(within(form).getByLabelText('SMTP port')).toHaveValue(587)
    expect(within(form).queryByRole('button', { name: 'Enter settings manually' })).not.toBeInTheDocument()

    // The address stays, as the first identity.
    expect(within(form).getByLabelText('Email address')).toHaveValue('me@home.example')
  })

  /** The domain's own document, naming `imap` and `smtp` hosts outside it. */
  function documentNaming(imap: string, smtp: string): Autoconfig {
    const suggestion = {
      ...SUGGESTION,
      source: 'autoconfig',
      origin: 'https://autoconfig.home.example/mail/config-v1.1.xml',
      login: 'address',
      imap: { host: imap, port: 993, tls: 'implicit', outside_domain: !imap.endsWith('.home.example') },
      smtp: { host: smtp, port: 465, tls: 'implicit', outside_domain: !smtp.endsWith('.home.example') },
    }
    return () => json(200, { domain: 'home.example', suggestion })
  }

  it('asks before filling a server outside the domain, and fills it on Use', async () => {
    const fetchMock = stubApi([], documentNaming('imap.hoster.example', 'smtp.home.example'))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example{Enter}')

    expect(await within(form).findByRole('status')).toHaveTextContent(
      'Settings published by the domain (https://autoconfig.home.example/mail/config-v1.1.xml). ' +
        'These settings send your password to a server outside home.example: imap.hoster.example. ' +
        'Use them only if you know your mail is hosted there.',
    )
    // Nothing is filled until the user says so.
    expect(within(form).queryByLabelText('IMAP server')).not.toBeInTheDocument()
    expect(within(form).queryByRole('group', { name: 'Your provider' })).not.toBeInTheDocument()

    await userEvent.click(within(form).getByRole('button', { name: 'Use' }))
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('imap.hoster.example')
    expect(within(form).getByLabelText('SMTP server')).toHaveValue('smtp.home.example')
    expect(within(form).getByLabelText('Login')).toHaveValue('me@home.example')
    expect(within(form).getByLabelText('Password')).toHaveFocus()
    expect(within(form).getByRole('status')).toHaveTextContent(/^Settings published by the domain .* Check them/)
    expect(within(form).queryByRole('button', { name: 'Use' })).not.toBeInTheDocument()

    await userEvent.type(within(form).getByLabelText('Password'), 'mailbox secret')
    await userEvent.click(within(form).getByRole('button', { name: 'Add account' }))
    await screen.findByRole('list', { name: 'Mail accounts' })
    // The flag is the lookup's, not the account's: the saved servers carry no outside_domain.
    expect(sent(fetchMock, 'POST', '/api/v1/accounts')).toMatchObject({
      imap: { host: 'imap.hoster.example', port: 993, tls: 'implicit' },
    })
    expect(sent(fetchMock, 'POST', '/api/v1/accounts')['imap']).not.toHaveProperty('outside_domain')
  })

  it("fills nothing on Don't use, offering the presets and manual entry", async () => {
    stubApi([], documentNaming('imap.hoster.example', 'smtp.relay.example'))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example{Enter}')
    // Both hosts named, in one sentence.
    expect(await within(form).findByRole('status')).toHaveTextContent(
      'These settings send your password to servers outside home.example: imap.hoster.example, smtp.relay.example.',
    )

    await userEvent.click(within(form).getByRole('button', { name: "Don't use" }))
    expect(within(form).getByRole('status')).toHaveTextContent(
      'Settings not used. Pick your provider or enter the settings yourself.',
    )
    expect(within(form).queryByRole('button', { name: 'Use' })).not.toBeInTheDocument()
    expect(within(form).getByRole('group', { name: 'Your provider' })).toBeInTheDocument()
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('')
    expect(within(form).getByLabelText('Login')).toHaveValue('')
  })

  it('drops a lookup still running when the user enters the settings by hand', async () => {
    let answer: (response: Response) => void = () => undefined
    stubApi([], () => new Promise((resolve) => (answer = resolve)))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Find settings' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    await userEvent.type(within(form).getByLabelText('IMAP server'), 'imap.typed.example')
    answer(json(200, { domain: 'home.example', suggestion: SUGGESTION }))
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(within(form).getByRole('status')).toBeEmptyDOMElement()
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('imap.typed.example')
    expect(within(form).getByLabelText('Login')).toHaveValue('')
  })

  it('forgets the settings found once the address changes, keeping the fields filled', async () => {
    stubApi([], () => json(200, { domain: 'home.example', suggestion: SUGGESTION }))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example{Enter}')
    expect(await within(form).findByRole('status')).toHaveTextContent(/^Settings from/)

    await userEvent.type(within(form).getByLabelText('Email address'), 'x')
    expect(within(form).getByRole('status')).toBeEmptyDOMElement()
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('mail.home.example')
  })

  it('offers the presets when nothing is found', async () => {
    const fetchMock = stubApi([])
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@mydomain.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Find settings' }))

    expect(await within(form).findByText(/No settings found for mydomain\.example\./)).toBeInTheDocument()
    expect(within(form).queryByLabelText('Login')).not.toBeInTheDocument()
    const presets = within(form).getByRole('group', { name: 'Your provider' })
    await userEvent.click(within(presets).getByRole('button', { name: 'Use Gmail' }))

    expect(within(form).getByRole('status')).toHaveTextContent(
      "Mailroom's own settings for Gmail. Gmail wants an app password, created in your Gmail account's " +
        'security settings, not your usual password.',
    )
    expect(within(form).getByLabelText('Password')).toHaveFocus()
    expect(within(form).getByLabelText('Login')).toHaveValue('me@mydomain.example')
    await userEvent.type(within(form).getByLabelText('Password'), 'app password')
    await userEvent.click(within(form).getByRole('button', { name: 'Add account' }))
    await screen.findByRole('list', { name: 'Mail accounts' })
    expect(sent(fetchMock, 'POST', '/api/v1/accounts')).toMatchObject({
      imap: { host: 'imap.gmail.com', port: 993, tls: 'implicit' },
      smtp: { host: 'smtp.gmail.com', port: 465, tls: 'implicit' },
      // Gmail's authentication server comes with its preset.
      authserv_id: 'mx.google.com',
    })
  })

  it('says Microsoft is not supported yet, leaving manual entry', async () => {
    const suggestion = {
      source: 'preset',
      origin: null,
      provider: 'Microsoft',
      supported: false,
      note: 'oauth_required',
      login: 'address',
      imap: { host: 'outlook.office365.com', port: 993, tls: 'implicit', outside_domain: false },
      smtp: { host: 'smtp.office365.com', port: 587, tls: 'starttls', outside_domain: false },
      authserv_id: null,
    }
    stubApi([], () => json(200, { domain: 'outlook.com', suggestion }))
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@outlook.com')
    await userEvent.click(within(form).getByRole('button', { name: 'Find settings' }))

    expect(await within(form).findByText(/Microsoft accounts are not supported yet/)).toBeInTheDocument()
    expect(within(form).queryByLabelText('IMAP server')).not.toBeInTheDocument()
    expect(within(form).queryByRole('group', { name: 'Your provider' })).not.toBeInTheDocument()
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    expect(within(form).getByLabelText('IMAP server')).toHaveValue('')
  })

  it.each([
    {
      answer: () => json(429, { detail: { code: 'autoconfig_busy', message: 'Too many lookups' } }),
      shown: 'Too many lookups: try again in a minute.',
    },
    {
      answer: () => json(400, { detail: { code: 'invalid_address', message: 'Not an email address.' } }),
      shown: 'Enter a whole email address, such as you@example.org.',
    },
  ])('says why the lookup failed and offers the presets ($shown)', async ({ answer, shown }) => {
    stubApi([], answer)
    renderSettings('/settings/accounts')

    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Find settings' }))

    expect(await within(form).findByText(shown)).toBeInTheDocument()
    expect(within(form).getByRole('group', { name: 'Your provider' })).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Enter settings manually' })).toBeInTheDocument()
  })

  it('says what an account sends by default', async () => {
    stubApi()
    renderSettings('/settings/accounts')
    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
    const form = screen.getByRole('form', { name: 'Add an account' })
    await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
    await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
    expect(within(form).getByRole('combobox', { name: 'Sending' })).toHaveAccessibleDescription(/Default: Drafts only$/)
  })

  it('edits an account, keeping the stored password unless one is typed', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: SERVER('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    expect(within(form).queryByLabelText(/\bid\b/i)).not.toBeInTheDocument()
    expect(within(form).getByLabelText('Password')).not.toBeRequired()
    // The server's part alone: the name and addresses are the other row's.
    expect(within(form).queryByLabelText('Account name')).not.toBeInTheDocument()
    await userEvent.clear(within(form).getByLabelText('IMAP server'))
    await userEvent.type(within(form).getByLabelText('IMAP server'), 'mail.example.org')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: SERVER('work') })).toHaveFocus()
    const body = sent(fetchMock, 'PUT', '/api/v1/accounts/1')
    expect(body).not.toHaveProperty('password')
    // What the part leaves out is sent back as it was.
    expect(body).toMatchObject({
      imap: { host: 'mail.example.org', port: 993, tls: 'implicit' },
      send_mode: 'drafts',
      identities: [{ address: 'alice@example.org', name: 'Alice' }],
    })
  })

  it('names an account and gives it a colour; unnamed, it goes by its login', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    const name = within(form).getByLabelText('Account name')
    expect(name).toHaveValue('')
    expect(name).toHaveAttribute('placeholder', 'work')
    expect(within(form).getByRole('radio', { name: 'No colour' })).toBeChecked()
    await userEvent.type(name, 'Work mail')
    await userEvent.click(within(form).getByRole('radio', { name: 'Teal' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: IDENTITY('Work mail') })).toHaveFocus()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ name: 'Work mail', colour: 'teal' })
    expect(screen.getByRole('heading', { name: 'Work mail', level: 2 })).toBeInTheDocument()
    const menu = screen.getByRole('list', { name: 'Accounts' })
    expect(within(menu).getByText('Work mail')).toBeInTheDocument()
    expect(within(menu).queryByText('work')).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Run filters on Work mail' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: IDENTITY('Work mail') }))
    const again = screen.getByRole('form', { name: 'Edit Work mail' })
    expect(within(again).getByLabelText('Account name')).toHaveValue('Work mail')
    expect(within(again).getByRole('radio', { name: 'Teal' })).toBeChecked()
    await userEvent.clear(within(again).getByLabelText('Account name'))
    await userEvent.click(within(again).getByRole('radio', { name: 'No colour' }))
    await userEvent.click(within(again).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: IDENTITY('work') })).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ name: null, colour: null })
  })

  it('edits the authentication server, keeping it through other changes and clearing it when emptied', async () => {
    const fetchMock = stubApi([{ ...WORK, authserv_id: 'mx.example.org' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: SERVER('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    const server = within(form).getByLabelText('Authentication server')
    expect(server).toHaveValue('mx.example.org')
    expect(server).toHaveAccessibleDescription(expect.stringContaining('Authentication-Results') as string)
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: SERVER('work') })).toHaveFocus()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ authserv_id: 'mx.example.org' })

    await userEvent.click(screen.getByRole('button', { name: SERVER('work') }))
    const again = screen.getByRole('form', { name: 'Edit work' })
    await userEvent.clear(within(again).getByLabelText('Authentication server'))
    await userEvent.type(within(again).getByLabelText('Authentication server'), '   ')
    await userEvent.click(within(again).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: SERVER('work') })).toHaveFocus()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ authserv_id: null })
  })

  it('keeps the name and colour through every save, even a name that is the login', async () => {
    const fetchMock = stubApi([{ ...WORK, name: 'work', colour: 'amber' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    expect(within(form).getByLabelText('Account name')).toHaveValue('work')
    expect(within(form).getByRole('radio', { name: 'Amber' })).toBeChecked()
    await userEvent.selectOptions(within(form).getByLabelText('Sending'), 'Off')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: IDENTITY('work') })).toHaveFocus()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({
      name: 'work',
      colour: 'amber',
      send_mode: 'off',
    })
    const body = sent(fetchMock, 'PUT', '/api/v1/accounts/1')
    expect(body).not.toHaveProperty('display_name')
  })

  it('shows a name another account has as refused on the name field', async () => {
    const fetchMock = stubApi([WORK, { ...WORK, id: 2, name: 'Home', login: 'home' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    const name = within(form).getByLabelText('Account name')
    await userEvent.type(name, '  HOME ')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    const refused = 'Another of your accounts already has this name.'
    expect(await within(form).findByText(refused)).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(expect.stringContaining(refused) as string)
    expect(within(form).getByText('Check the highlighted fields.')).toBeInTheDocument()
    expect(within(form).queryByText(NAME_TAKEN)).not.toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ name: 'HOME' })

    await userEvent.clear(name)
    await userEvent.type(name, 'Work')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: IDENTITY('Work') })).toHaveFocus()
  })

  it('edits every identity: adds one, picks the default and removes another', async () => {
    const fetchMock = stubApi([
      {
        ...WORK,
        identities: [
          { address: 'alice@example.org', name: 'Alice', default: true },
          { address: 'boss@example.org', name: 'The boss', default: false },
        ],
      },
    ])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    expect(within(form).getByLabelText('Other address 1')).toHaveValue('boss@example.org')
    expect(within(form).getByLabelText('Name for other address 1')).toHaveValue('The boss')
    await userEvent.click(within(form).getByRole('button', { name: 'Add another address' }))
    await userEvent.type(within(form).getByLabelText('Other address 2'), 'info@example.org')
    await userEvent.selectOptions(within(form).getByLabelText('Send as by default'), 'info@example.org')
    await userEvent.click(within(form).getByRole('button', { name: 'Remove other address 1' }))
    expect(within(form).getByRole('button', { name: 'Add another address' })).toHaveFocus()
    expect(within(form).getByLabelText('Other address 1')).toHaveValue('info@example.org')
    expect(within(form).getByLabelText('Send as by default')).toHaveDisplayValue('info@example.org')
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: IDENTITY('work') })).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({
      identities: [
        { address: 'alice@example.org', name: 'Alice', default: false },
        { address: 'info@example.org', name: null, default: true },
      ],
    })
  })

  it('shows a refused name and colour next to their controls', async () => {
    stubApi()
    const issues = [
      { path: ['name'], message: 'must not be blank' },
      { path: ['colour'], message: 'is not one of the colours' },
    ]
    const base = vi.mocked(fetch)
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? Promise.resolve(json(400, { detail: { code: 'invalid_account', message: '…', issues } }))
          : base(path, init),
      ),
    )
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    const name = within(form).getByLabelText('Account name')
    expect(await within(form).findByText('must not be blank')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(expect.stringContaining('must not be blank') as string)
    expect(within(form).getByRole('group', { name: 'Colour' })).toHaveAccessibleDescription('is not one of the colours')
  })

  it('marks the identity a refusal is about', async () => {
    stubApi([{ ...WORK, identities: [...WORK.identities, { address: 'boss@example.org', default: false }] }])
    const issues = [{ path: ['identities', 1, 'address'], message: 'already used by account "home"' }]
    const base = vi.mocked(fetch)
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? Promise.resolve(json(400, { detail: { code: 'invalid_account', message: '…', issues } }))
          : base(path, init),
      ),
    )
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await within(form).findByText('already used by account "home"')).toBeInTheDocument()
    expect(within(form).getByLabelText('Other address 1')).toHaveAttribute('aria-invalid', 'true')
    expect(within(form).getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'false')

    // Its place is gone once it is removed: no issue moves onto another identity.
    await userEvent.click(within(form).getByRole('button', { name: 'Remove other address 1' }))
    expect(within(form).queryByText('already used by account "home"')).not.toBeInTheDocument()
  })

  it('tests the login and reports a refusal', async () => {
    stubApi([WORK, { ...WORK, id: 2, name: 'old', login: 'bob@example.org' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Test the login of work' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The login works.')

    await userEvent.click(within(screen.getByRole('list', { name: 'Accounts' })).getByRole('link', { name: 'old' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Test the login of old' }))
    expect(await within(screen.getByRole('region', { name: 'Server and password' })).findByRole('alert')).toHaveTextContent(
      'The mail server rejected the login for this account: use Edit in Server and password to enter its password again.',
    )
  })

  it('points a refused sign-in at signing in again', async () => {
    stubApi([{ ...WORK, name: 'work', login: 'bob@example.org', sign_in: 'google' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Test the login of work' }))
    expect(await within(screen.getByRole('region', { name: 'Server and password' })).findByRole('alert')).toHaveTextContent(
      "The mail server rejected this account's sign-in through Google: use Edit in Server and password to sign in again.",
    )
  })

  it('says when the login test met a certificate that did not verify', async () => {
    stubApi([{ ...WORK, name: 'selfsigned', login: 'carol@example.org' }])
    renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Test the login of selfsigned' }))
    expect(await within(screen.getByRole('region', { name: 'Server and password' })).findByRole('alert')).toHaveTextContent(
      'The mail server for this account could not be reached. Its TLS certificate did not verify.',
    )
  })

  it('removes an account only once confirmed, going back to the list', async () => {
    stubApi()
    const router = renderSettings('/settings/accounts/1')

    await userEvent.click(await screen.findByRole('button', { name: 'Remove work' }))
    expect(screen.getByText('Remove work and its filters? The mail on the server stays.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove for good' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Remove work' })).toHaveFocus()

    await userEvent.click(screen.getByRole('button', { name: 'Remove work' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    expect(await within(await screen.findByRole('region', { name: 'Mail accounts' })).findByText('No accounts yet.')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/accounts')
  })

  it('goes back to the list once an account is removed, without asking about its page left unsaved', async () => {
    stubApi()
    const router = renderSettings('/settings/accounts/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Change what work keeps Handled as' }))
    await userEvent.click(within(screen.getByRole('form', { name: 'What work keeps Handled as' })).getByRole('radio', { name: 'Keyword' }))

    await userEvent.click(screen.getByRole('button', { name: 'Remove work' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/accounts')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each(['added', 'changed', 'removed'])('forgets which servers keep keywords once an account is %s', async (change) => {
    stubApi()
    const cache = createQueryClient()
    cache.setQueryData(KEYWORDS_KEY, [{ account_id: 1, keywords: false }])
    renderSettings(change === 'added' ? '/settings/accounts' : '/settings/accounts/1', { queryClient: cache })

    if (change === 'added') {
      await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
      const form = screen.getByRole('form', { name: 'Add an account' })
      await userEvent.type(within(form).getByLabelText('Email address'), 'me@home.example')
      await userEvent.click(within(form).getByRole('button', { name: 'Enter settings manually' }))
      await userEvent.type(within(form).getByLabelText('Login'), 'me@home.example')
      await userEvent.type(within(form).getByLabelText('Password'), 'mailbox secret')
      await userEvent.type(within(form).getByLabelText('IMAP server'), 'imap.home.example')
      await userEvent.type(within(form).getByLabelText('SMTP server'), 'smtp.home.example')
      await userEvent.click(within(form).getByRole('button', { name: 'Add account' }))
    } else if (change === 'changed') {
      await userEvent.click(await screen.findByRole('button', { name: SERVER('work') }))
      await userEvent.click(within(screen.getByRole('form')).getByRole('button', { name: 'Save' }))
    } else {
      await userEvent.click(await screen.findByRole('button', { name: 'Remove work' }))
      await userEvent.click(screen.getByRole('button', { name: 'Remove for good' }))
    }

    await waitFor(() => {
      expect(cache.getQueryData(KEYWORDS_KEY)).toBeUndefined()
    })
  })

  it('turns Run filters on and off', async () => {
    const fetchMock = stubApi()
    renderSettings('/settings/accounts/1')

    const toggle = await screen.findByRole('switch', { name: 'Run filters on work' })
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAccessibleDescription(
      'Off: nothing runs on this account until you turn it on. Default: off',
    )
    expect(screen.getByText('Default: Follow your list')).toBeInTheDocument()
    await userEvent.click(toggle)
    await waitFor(() => {
      expect(toggle).toBeChecked()
    })
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1/filter-settings')).toEqual({
      run_filters: true,
    })
    await userEvent.click(toggle)
    await waitFor(() => {
      expect(toggle).not.toBeChecked()
    })
  })

  it('lists an account without Run filters where the instance runs no filters', async () => {
    stubApi([{ ...WORK, run_filters: undefined }])
    renderSettings('/settings/accounts/1', { features: ['mail', 'mcp'] })

    expect(await screen.findByRole('button', { name: IDENTITY('work') })).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByText('Run filters')).not.toBeInTheDocument()
  })

  it.each([
    { features: ['mcp' as const], shown: true },
    { features: ['filters' as const], shown: false },
  ])('asks for the send mode only where something sends ($features)', async ({ features, shown }) => {
    const fetchMock = stubApi([{ ...WORK, send_mode: 'approval' }])
    renderSettings('/settings/accounts/1', { features })

    await userEvent.click(await screen.findByRole('button', { name: IDENTITY('work') }))
    const form = screen.getByRole('form', { name: 'Edit work' })
    expect(within(form).queryByLabelText('Sending') !== null).toBe(shown)
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await screen.findByRole('button', { name: IDENTITY('work') })
    expect(sent(fetchMock, 'PUT', '/api/v1/accounts/1')).toMatchObject({ send_mode: 'approval' })
  })
  it("shows each account's usage, warning from 90% on", async () => {
    const GiB = 1024 ** 3
    stubApi([WORK, { ...WORK, id: 2, name: 'full', login: 'full@example.org' }], undefined, (account) =>
      json(200, {
        account_id: account.id,
        storage: account.id === 1 ? { used: GiB / 2, limit: 2 * GiB } : { used: 0.9 * GiB, limit: GiB },
        messages: account.id === 1 ? { used: 1200, limit: 10000 } : null,
      }),
    )
    renderSettings('/settings/accounts/1')

    const storage = await screen.findByRole('meter', { name: 'Storage used by work' })
    expect(storage).toHaveAttribute('aria-valuetext', '512 MB of 2 GB (25%)')
    expect(storage).not.toHaveAttribute('data-warning')
    expect(storage).toHaveAttribute('aria-valuenow', '25')
    expect(storage).toHaveAttribute('aria-valuemax', '100')
    expect(screen.getByRole('meter', { name: 'Messages kept by work' })).toHaveAttribute(
      'aria-valuetext',
      '1,200 of 10,000 (12%)',
    )

    await userEvent.click(within(screen.getByRole('list', { name: 'Accounts' })).getByRole('link', { name: 'full' }))
    const full = await screen.findByRole('meter', { name: 'Storage used by full' })
    expect(full).toHaveAttribute('data-warning', 'nearly-full')
    expect(full).toHaveAttribute('aria-valuetext', 'Nearly full: 921.6 MB of 1 GB (90%)')
    expect(screen.queryByRole('meter', { name: 'Messages kept by full' })).not.toBeInTheDocument()
  })

  it('shows the real share past the limit, and a limit of 0, as over quota with the bar full', async () => {
    stubApi([WORK, { ...WORK, id: 2, name: 'none', login: 'none@example.org' }], undefined, (account) =>
      json(200, {
        account_id: account.id,
        storage: account.id === 1 ? { used: 1.1 * 1024 ** 3, limit: 1024 ** 3 } : { used: 5 * 1024 ** 3, limit: 0 },
        messages: account.id === 1 ? { used: 0, limit: 0 } : null,
      }),
    )
    renderSettings('/settings/accounts/1')

    const over = await screen.findByRole('meter', { name: 'Storage used by work' })
    expect(over).toHaveAttribute('aria-valuetext', 'Over quota: 1.1 GB of 1 GB (110%)')
    expect(over).toHaveAttribute('aria-valuenow', '100')
    expect(over).toHaveAttribute('data-warning', 'over')
    expect(over.firstElementChild).toHaveStyle({ width: '100%' })
    expect(screen.getByText('Over quota: 1.1 GB of 1 GB (110%)')).toBeInTheDocument()

    const empty = screen.getByRole('meter', { name: 'Messages kept by work' })
    expect(empty).toHaveAttribute('aria-valuetext', 'Over quota: 0 of 0')
    expect(empty).toHaveAttribute('aria-valuenow', '100')

    await userEvent.click(within(screen.getByRole('list', { name: 'Accounts' })).getByRole('link', { name: 'none' }))
    const zero = await screen.findByRole('meter', { name: 'Storage used by none' })
    expect(zero).toHaveAttribute('aria-valuetext', 'Over quota: 5 GB of 0 byte')
    expect(zero).toHaveAttribute('data-warning', 'over')
  })

  it('says the usage is unknown where the server reports none', async () => {
    stubApi()
    renderSettings('/settings/accounts/1')
    expect(await screen.findByText('Usage unknown: the mail server does not report it.')).toBeInTheDocument()
    expect(screen.queryByRole('meter')).not.toBeInTheDocument()
  })

  it('shows a usage that failed quietly, and asks again', async () => {
    let down = true
    stubApi([WORK, { ...WORK, id: 2, name: 'down', login: 'down@example.org' }], undefined, (account) =>
      account.id === 2 && down
        ? json(502, { detail: { code: 'unreachable', message: 'The mail server for this account could not be reached.' } })
        : json(200, { account_id: account.id, storage: { used: 1024, limit: 2048 }, messages: null }),
    )
    renderSettings('/settings/accounts/2')

    const usage = await screen.findByRole('region', { name: 'Mailbox usage' })
    expect(
      await within(usage).findByText(/^Usage not available: The mail server for this account could not be reached\./),
    ).toBeInTheDocument()
    expect(within(usage).queryByRole('alert')).not.toBeInTheDocument()

    down = false
    await userEvent.click(within(usage).getByRole('button', { name: 'Check again' }))
    expect(await screen.findByRole('meter', { name: 'Storage used by down' })).toBeInTheDocument()
  })
})
