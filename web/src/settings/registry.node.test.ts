import { describe, expect, it } from 'vitest'

import { ALL_FEATURES, type Feature } from '@/api/auth.ts'
import en from '@/locales/en/common.json'

import { offeredCategories, offeredSections, SETTINGS_CATEGORIES, SETTINGS_SECTIONS } from './registry.ts'

const NONE: ReadonlySet<Feature> = new Set()

describe('the settings registry', () => {
  it('puts every section in exactly one category, each id once, every category with a section', () => {
    const ids = SETTINGS_SECTIONS.map((section) => section.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const section of SETTINGS_SECTIONS) {
      expect(SETTINGS_CATEGORIES).toContain(section.category)
    }
    for (const category of SETTINGS_CATEGORIES) {
      expect(SETTINGS_SECTIONS.some((section) => section.category === category)).toBe(true)
    }
  })

  it('names every section and gives it words to be found by, in English and Italian', async () => {
    const it = (await import('@/locales/it/common.json')).default
    for (const strings of [en, it]) {
      const named = strings.settings.sections as Record<string, { title?: string; keywords?: string } | undefined>
      const missing = SETTINGS_SECTIONS.filter(({ id }) => !named[id]?.title || !named[id].keywords).map(({ id }) => id)
      expect(missing).toEqual([])
    }
  })

  it('keeps account sections under Accounts and the instance one under Instance', () => {
    const accountCategories = SETTINGS_SECTIONS.filter((section) => section.scope === 'account').map((section) => section.category)
    expect(new Set(accountCategories)).toEqual(new Set(['accounts']))
    for (const section of SETTINGS_SECTIONS) {
      expect(section.scope === 'instance').toBe(section.category === 'instance')
    }
  })

  it("holds each account's own settings on its page, in the mockup's order", () => {
    expect(SETTINGS_SECTIONS.filter((section) => section.scope === 'account').map((section) => section.id)).toEqual([
      'account-identity',
      'signatures',
      'account-server',
      'account-run-filters',
      'account-handled',
      'index',
      'vacation',
      'account-quota',
    ])
  })

  it.each([
    {
      feature: 'mail' as const,
      gone: ['mark-read', 'conversations', 'remote-senders', 'text-senders', 'undo-send', 'notifications', 'index-age', 'index', 'vacation'],
    },
    { feature: 'mcp' as const, gone: ['connected-apps'] },
    { feature: 'filters' as const, gone: ['account-run-filters'] },
  ])('hides the sections only $feature offers', ({ feature, gone }) => {
    const without = new Set([...ALL_FEATURES].filter((each) => each !== feature))
    const all = offeredSections(ALL_FEATURES, true).map((section) => section.id)
    const left = offeredSections(without, true).map((section) => section.id)
    expect(all.filter((id) => !left.includes(id))).toEqual(gone)
  })

  it('offers a category only with a section in it, and Instance only to an admin', () => {
    expect(offeredCategories(ALL_FEATURES, true)).toEqual([...SETTINGS_CATEGORIES])
    expect(offeredCategories(ALL_FEATURES, false)).not.toContain('instance')
    expect(offeredCategories(new Set(['filters']), false)).toEqual(['general', 'appearance', 'accounts', 'security', 'apps'])
    expect(offeredCategories(NONE, false)).toEqual(['general', 'appearance', 'accounts', 'security'])
    expect(offeredSections(NONE, false, 'accounts').map((section) => section.id)).toEqual([
      'accounts',
      'account-identity',
      'account-server',
      'account-quota',
    ])
  })
})
