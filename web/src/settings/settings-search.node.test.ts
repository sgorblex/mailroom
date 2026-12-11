import { describe, expect, it } from 'vitest'

import type { Account } from '@/api/accounts.ts'
import { ALL_FEATURES } from '@/api/auth.ts'
import i18n from '@/i18n/i18n.ts'

import { offeredSections } from './registry.ts'
import { searchPlaces, sectionPlaces } from './settings-search.ts'

const account = (id: number, name: string): Account => ({
  id,
  name,
  display_name: name,
  colour: null,
  authserv_id: null,
  login: `${name}@example.org`,
  send_mode: 'drafts',
  imap: { host: 'imap.example.org', port: 993, tls: 'implicit' },
  smtp: { host: 'smtp.example.org', port: 465, tls: 'implicit' },
  identities: [],
  auto_approve: [],
  has_password: true,
})

const ALL = offeredSections(ALL_FEATURES)

/** The keys of the places `query` finds in `language`, the accounts given. */
function found(query: string, language = 'en', accounts: Account[] = []): string[] {
  return searchPlaces(sectionPlaces(ALL, accounts), query, i18n.getFixedT(language)).map((place) => place.key)
}

describe('the settings search', () => {
  it.each([
    { query: 'out of office', language: 'en', keys: ['vacation'] },
    { query: 'REMOTE images', language: 'en', keys: ['remote-senders'] },
    { query: 'remote mail', language: 'en', keys: [] },
    { query: 'security', language: 'en', keys: ['password', 'linked-sign-in', 'sessions'] },
    { query: 'fuso', language: 'it', keys: ['time-zone'] },
    { query: 'densita', language: 'it', keys: ['appearance'] },
    { query: 'SICURÈZZA', language: 'it', keys: ['password', 'linked-sign-in', 'sessions'] },
    { query: 'risposta automatica', language: 'it', keys: ['vacation'] },
    { query: 'out of office', language: 'it', keys: [] },
    { query: '   ', language: 'en', keys: [] },
    { query: 'dark mode', language: 'en', keys: ['appearance'] },
    { query: 'timezone', language: 'en', keys: ['time-zone'] },
    { query: 'modalita scura', language: 'it', keys: ['appearance'] },
    { query: 'ferie', language: 'it', keys: ['vacation'] },
  ])('finds "$query" in $language by name, words and category, every word', ({ query, language, keys }) => {
    expect(found(query, language)).toEqual(keys)
  })

  it('puts the sections whose name holds the words first', () => {
    expect(found('folders')).toEqual(['index', 'mark-read', 'notifications'])
  })

  it('finds an account section once per account, and by the account name', () => {
    const accounts = [account(1, 'work'), account(2, 'home')]
    expect(found('quota', 'en', accounts)).toEqual(['account-quota:1', 'account-quota:2'])
    expect(found('quota home', 'en', accounts)).toEqual(['account-quota:2'])
    expect(found('quota')).toEqual(['account-quota'])
  })
})
