import { useCallback, useContext } from 'react'
import type { TFunction } from 'i18next'
import { useNavigate } from '@tanstack/react-router'

import type { Account } from '@/api/accounts.ts'
import { listIdentities } from '@/api/sso.ts'
import { AuthContext } from '@/auth/auth-context.ts'
import { useSignInWays } from '@/auth/sso.ts'
import { folded } from '@/lib/folded.ts'
import { useLoad } from '@/lib/use-load.ts'

import { sectionTitle, type SectionContext, type SettingsSection } from './registry.ts'

/**
 * Those of `sections` that show something for this user (`available`), as their pages would: the
 * search and the palette offer no section that renders nothing.
 */
export function useAvailableSections(sections: readonly SettingsSection[]): SettingsSection[] {
  const ways = useSignInWays()
  // Outside the app's provider (the palette's tests), as for a user with a password.
  const auth = useContext(AuthContext)
  // Failing, as on the page: no linked sign-ins to show.
  const linked = useLoad(listIdentities, () => '').state
  const context: SectionContext = {
    passwords: ways.passwords,
    sso: ways.sso?.enabled === true,
    linkedSignIns: linked.kind === 'loaded' ? linked.value.length : 0,
    hasPassword: auth?.status !== 'signed-in' || auth.user.has_password,
  }
  return sections.filter((section) => section.available?.(context) ?? true)
}

/**
 * Where a section is found: its category's page, or for an account section one account's page
 * (`account`), or Accounts while the user has none.
 */
export interface SectionPlace {
  /** Unique among the places. */
  key: string
  section: SettingsSection
  account: Account | null
}

/** The places of `sections`: each once, an account section once per account in `accounts`. */
export function sectionPlaces(sections: readonly SettingsSection[], accounts: readonly Account[]): SectionPlace[] {
  return sections.flatMap((section): SectionPlace[] =>
    section.scope === 'account' && accounts.length > 0
      ? accounts.map((account) => ({ key: `${section.id}:${String(account.id)}`, section, account }))
      : [{ key: section.id, section, account: null }],
  )
}

/** Where a place is, in words: its category, and its account's name for an account's. */
export function placeWhere(place: SectionPlace, t: TFunction): string {
  const category = t(`settings.categories.${place.section.category}`)
  return place.account === null ? category : t('settings.search.inAccount', { category, account: place.account.display_name })
}

/**
 * The places `query` finds, by the section's name, its words and its category's name in the
 * reader's language (and an account's name): each of the query's words must occur in them, case and
 * accents aside. Those whose name holds more of the words come first, else in page order.
 */
export function searchPlaces(places: readonly SectionPlace[], query: string, t: TFunction): SectionPlace[] {
  const words = folded(query).split(/\s+/).filter((word) => word !== '')
  if (words.length === 0) {
    return []
  }
  return places
    .flatMap((place) => {
      const title = folded(t(sectionTitle(place.section)))
      const text = [
        title,
        folded(t(place.section.keywords)),
        folded(t(`settings.categories.${place.section.category}`)),
        folded(place.account?.display_name ?? ''),
      ].join(' ')
      return words.every((word) => text.includes(word))
        ? [{ place, score: words.filter((word) => title.includes(word)).length }]
        : []
    })
    .sort((a, b) => b.score - a.score)
    .map(({ place }) => place)
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** A visit to the section the hash names, new each time: the same one opened twice is a second. */
    sectionVisit?: number
  }
}

let visits = 0

/** Opens a place's page at its section, which then comes into view and takes the focus. */
export function useOpenPlace(): (place: SectionPlace) => void {
  const navigate = useNavigate()
  return useCallback(
    ({ section, account }: SectionPlace) => {
      visits += 1
      const state = { sectionVisit: visits }
      const hash = section.id
      if (section.scope !== 'account') {
        void navigate({ to: '/settings/$category', params: { category: section.category }, hash, state })
      } else if (account !== null) {
        void navigate({ to: '/settings/accounts/$accountId', params: { accountId: String(account.id) }, hash, state })
      } else {
        // No account yet to show it on: the list of them, where one is added.
        void navigate({ to: '/settings/accounts', hash: 'accounts', state })
      }
    },
    [navigate],
  )
}
