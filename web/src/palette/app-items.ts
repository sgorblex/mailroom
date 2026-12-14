import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { listAccounts } from '@/api/accounts.ts'
import { DENSITIES, READING_PANES, TEXT_SIZES, THEMES } from '@/api/auth.ts'
import { ALL_ACCOUNTS, type RuleSetAccount } from '@/api/filters.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { AuthContext, useAppearance } from '@/auth/auth-context.ts'
import { folderLabel } from '@/filters/describe.ts'
import { ADMIN_TABS } from '@/admin/tabs.ts'
import { navPages } from '@/auth/nav-pages.ts'
import { ruleSetsQuery, useSuggestionCount } from '@/filters/queries.ts'
import { ACCOUNTS_KEY } from '@/mail/queries.ts'
import { offeredCategories, offeredSections, sectionTitle, type SettingsSection } from '@/settings/registry.ts'
import { placeWhere, sectionPlaces, useAvailableSections, useOpenPlace } from '@/settings/settings-search.ts'

import type { PaletteItem } from './palette.ts'
import type { SignOutEntry } from './palette-host.tsx'

/** The look's choices the palette sets, each with its options' names under `appearance.<names>`. */
const LOOK_CHOICES = [
  { key: 'theme', values: THEMES, name: 'theme', names: 'themes' },
  { key: 'density', values: DENSITIES, name: 'density', names: 'densities' },
  { key: 'text_size', values: TEXT_SIZES, name: 'textSize', names: 'textSizes' },
  { key: 'reading_pane', values: READING_PANES, name: 'readingPane', names: 'readingPanes' },
] as const

/**
 * The entries of every page: the app's pages (Admin's tabs to an admin), the settings' categories and their sections (an
 * account section once per account), each rule set by name, account, folder and trigger where the
 * instance runs filters (and *Review filter suggestions* while some are open), the look's choices other than the current ones, and Sign out. A choice
 * the server refuses goes to `onFailure`.
 */
export function useAppPaletteItems(signOut: SignOutEntry | undefined, onFailure: (message: string) => void): PaletteItem[] {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const auth = useContext(AuthContext)
  const features = auth?.features ?? new Set()
  const signedIn = auth?.status === 'signed-in' ? auth.user : null
  const { appearance, save } = useAppearance()

  const pages = navPages(features, signedIn?.is_admin === true).map(
    (page): PaletteItem => ({
      id: `page:${page.to}`,
      group: 'pages',
      label: t(page.label),
      run: () => {
        void navigate({ to: page.to })
      },
    }),
  )
  const adminTabs = (signedIn?.is_admin === true ? ADMIN_TABS : []).map(
    (tab): PaletteItem => ({
      id: `admin:${tab.id}`,
      group: 'pages',
      label: t('palette.adminTab', { tab: t(`admin.tabs.${tab.id}`) }),
      keywords: t(`admin.keywords.${tab.id}`),
      run: () => {
        void navigate({ to: tab.to })
      },
    }),
  )
  const paths = new Set<string>(pages.map((page) => page.id))
  const offered = signedIn === null ? [] : offeredSections(features)
  /** A section with its category's id is listed as that category. */
  const categoryOwn = (section: SettingsSection): boolean => section.scope !== 'account' && section.id === section.category
  const categories = (signedIn === null ? [] : offeredCategories(features))
    // A category that is also one of the app's pages (Accounts) is listed once, as that page.
    .filter((category) => !paths.has(`page:/settings/${category}`))
    .map(
    (category): PaletteItem => ({
      id: `settings:${category}`,
      group: 'pages',
      label: t('palette.settingsCategory', { category: t(`settings.categories.${category}`) }),
      keywords: t('palette.settingsKeywords'),
      run: () => {
        void navigate({ to: '/settings/$category', params: { category } })
      },
    }),
  )

  const filters = signedIn !== null && features.has('filters')
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), enabled: signedIn !== null })
  const openPlace = useOpenPlace()
  const available = useAvailableSections(offered)
  const sections = sectionPlaces(
    available.filter((section) => !categoryOwn(section)),
    accounts.data ?? [],
  ).map(
      (place): PaletteItem => ({
        id: `settingsSection:${place.key}`,
        group: 'sections',
        label: t('palette.settingsSection', { section: t(sectionTitle(place.section)) }),
        detail: placeWhere(place, t),
        keywords: `${t(place.section.keywords)} ${t('palette.settingsKeywords')}`,
        run: () => {
          openPlace(place)
        },
      }),
    )
  const owners: RuleSetAccount[] = filters ? [ALL_ACCOUNTS, ...(accounts.data ?? []).map((account) => account.id)] : []
  const ruleSets = useQueries({
    queries: owners.map((owner) => ({
      ...ruleSetsQuery(owner),
      // A rule set's own page does not write into this cache: read again each time the palette
      // opens, the last list shown meanwhile, so a rename or a new one is never missed.
      staleTime: 0,
    })),
  })
  const ruleSetItems = ruleSets.flatMap((query, at) => {
    const owner = owners[at]
    const detail =
      owner === ALL_ACCOUNTS ? t('palette.allAccounts') : accounts.data?.find((account) => account.id === owner)?.display_name
    return (query.data ?? []).map(
      (ruleSet): PaletteItem => ({
        id: `ruleSet:${String(ruleSet.id)}`,
        group: 'ruleSets',
        label: ruleSet.name,
        detail: [detail, folderLabel(ruleSet.folder)].filter(Boolean).join(' · '),
        keywords: `${t(`palette.ruleSetTriggers.${ruleSet.trigger}`)} ${t('palette.ruleSetKeywords')}`,
        run: () => {
          void navigate({ to: '/filters/$ruleSetId', params: { ruleSetId: String(ruleSet.id) } })
        },
      }),
    )
  })

  const look = signedIn === null
    ? []
    : LOOK_CHOICES.flatMap(({ key, values, name, names }) =>
        values
          .filter((value) => appearance[key] !== value)
          .map(
            (value): PaletteItem => ({
              id: `look:${key}:${value}`,
              group: 'appearance',
              label: t('palette.lookChoice', { choice: t(`appearance.${name}`), value: t(`appearance.${names}.${value}`) }),
              keywords: t('palette.appearanceKeywords'),
              run: () => {
                save({ [key]: value }).catch((error: unknown) => {
                  onFailure(apiErrorMessage(error, t('appearance.saveFailed')))
                })
              },
            }),
          ),
      )

  const suggestionCount = useSuggestionCount(filters)
  const suggestions: PaletteItem[] =
    suggestionCount === 0
      ? []
      : [
          {
            id: 'filterSuggestions',
            group: 'pages',
            label: t('palette.suggestions'),
            detail: t('nav.suggestions', { count: suggestionCount }),
            keywords: t('palette.suggestionsKeywords'),
            run: () => {
              void navigate({ to: '/filters', hash: 'filter-suggestions' })
            },
          },
        ]

  const account: PaletteItem[] =
    signOut === undefined
      ? []
      : [{ id: 'signOut', group: 'account', label: t('auth.signOut'), disabledReason: signOut.disabledReason, run: signOut.run }]
  // The sections last: many, they give way to the rest where both match as well.
  return [...pages, ...suggestions, ...adminTabs, ...categories, ...ruleSetItems, ...look, ...account, ...sections]
}
