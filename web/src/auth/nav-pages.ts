import { Activity, AtSign, HeartPulse, House, ListFilter, Mail, Settings, Users, type LucideIcon } from 'lucide-react'

import type { Appearance, Feature } from '@/api/auth.ts'
import { WRITES_MAIL } from '@/auth/feature-route.tsx'

export type NavPath = '/' | '/mail' | '/settings/accounts' | '/filters' | '/activity' | '/users' | '/settings' | '/health'

export interface NavPage {
  to: NavPath
  /** Its name's key in the `common` namespace. */
  label: string
  icon: LucideIcon
  /**
   * Where the app shell offers it: `tab` in the header's nav and as a tab on phones, `nav` in the
   * header's nav and under More on phones, `user` in the user menu.
   */
  place: 'tab' | 'nav' | 'user'
}

/** The pages the app shell and its command palette offer: only the instance's features, Users only to an admin. */
export function navPages(features: ReadonlySet<Feature>, isAdmin: boolean): NavPage[] {
  const pages: (NavPage | false)[] = [
    { to: '/', label: 'nav.home', icon: House, place: 'tab' },
    features.has('mail') && { to: '/mail', label: 'nav.mail', icon: Mail, place: 'tab' },
    { to: '/settings/accounts', label: 'nav.accounts', icon: AtSign, place: 'nav' },
    features.has('filters') && { to: '/filters', label: 'nav.filters', icon: ListFilter, place: 'tab' },
    WRITES_MAIL.some((feature) => features.has(feature)) && { to: '/activity', label: 'nav.activity', icon: Activity, place: 'nav' },
    isAdmin && { to: '/users', label: 'nav.users', icon: Users, place: 'nav' },
    { to: '/settings', label: 'nav.settings', icon: Settings, place: 'user' },
    { to: '/health', label: 'health.title', icon: HeartPulse, place: 'user' },
  ]
  return pages.filter((page) => page !== false)
}

/** The page each `home` choice opens instead of the dashboard. */
export const HOME_PAGES: Record<Exclude<Appearance['home'], 'dashboard'>, NavPath> = {
  mail: '/mail',
  filters: '/filters',
  accounts: '/settings/accounts',
  activity: '/activity',
}
