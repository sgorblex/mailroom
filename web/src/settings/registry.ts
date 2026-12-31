import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import {
  AtSign,
  BellRing,
  Blocks,
  BookOpen,
  Palette,
  PenLine,
  Shield,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react'

import type { Account } from '@/api/accounts.ts'
import type { Feature } from '@/api/auth.ts'
import { canHandleMailLinks } from '@/lib/mail-links.ts'

/** The settings' categories, in menu order; each is also its page's path (`/settings/<id>`). */
export const SETTINGS_CATEGORIES = [
  'general',
  'appearance',
  'reading',
  'writing',
  'notifications',
  'accounts',
  'security',
  'apps',
] as const
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number]

export const CATEGORY_ICONS: Record<SettingsCategory, LucideIcon> = {
  general: SlidersHorizontal,
  appearance: Palette,
  reading: BookOpen,
  writing: PenLine,
  notifications: BellRing,
  accounts: AtSign,
  security: Shield,
  apps: Blocks,
}

export function isSettingsCategory(name: string): name is SettingsCategory {
  return (SETTINGS_CATEGORIES as readonly string[]).includes(name)
}

/** What a section of one account's page is given. */
export interface AccountSectionProps {
  account: Account
  /** The account changed: what depends on it is read again. */
  onChange: () => void
}

interface SectionBase {
  /** Unique; also the section's anchor on its page (`/settings/reading#conversations`). */
  id: string
  category: SettingsCategory
  /**
   * Where the instance offers it: while it runs any of these features; always when left out.
   * A category none of whose sections are offered is not offered either.
   */
  feature?: readonly Feature[]
  /** Its name and the words a search finds it by, under `settings.sections.<id>` in `common`. */
  keywords: `settings.sections.${string}.keywords`
  /**
   * Whether it shows anything for this user, for a section that may render nothing: one that does
   * not is not offered by the search nor the palette. Always when left out.
   */
  available?: (context: SectionContext) => boolean
}

/** What the web reads of the instance and the user for the sections' `available`. */
export interface SectionContext {
  /** Whether passwords work; `null` while not known. */
  passwords: boolean | null
  /** Whether sign-in through the identity provider is on. */
  sso: boolean
  /** How many sign-ins the user has linked. */
  linkedSignIns: number
  /** Whether the user has a password (one who signed up through the provider has none). */
  hasPassword: boolean
}

/**
 * One section: `user` on its category's page; `account` on each account's page
 * (`/settings/accounts/$accountId`). The node is loaded with its category's other sections, when one
 * of them is first shown.
 */
export type SettingsSection = SectionBase &
  (
    | { scope: 'user'; node: LazyExoticComponent<ComponentType> }
    | { scope: 'account'; node: LazyExoticComponent<ComponentType<AccountSectionProps>> }
  )

const general = (): Promise<typeof import('@/settings/sections/general.tsx')> => import('@/settings/sections/general.tsx')
const appearance = (): Promise<typeof import('@/settings/sections/appearance.tsx')> => import('@/settings/sections/appearance.tsx')
const reading = (): Promise<typeof import('@/settings/sections/reading.tsx')> => import('@/settings/sections/reading.tsx')
const writing = (): Promise<typeof import('@/settings/sections/writing.tsx')> => import('@/settings/sections/writing.tsx')
const notifications = (): Promise<typeof import('@/settings/sections/notifications.tsx')> => import('@/settings/sections/notifications.tsx')
const accounts = (): Promise<typeof import('@/settings/sections/accounts.tsx')> => import('@/settings/sections/accounts.tsx')
const security = (): Promise<typeof import('@/settings/sections/security.tsx')> => import('@/settings/sections/security.tsx')
const apps = (): Promise<typeof import('@/settings/sections/apps.tsx')> => import('@/settings/sections/apps.tsx')

/** Each category's code, the module its sections' nodes load: what the preload fetches ahead. */
export const CATEGORY_CODE: Record<SettingsCategory, () => Promise<unknown>> = {
  general,
  appearance,
  reading,
  writing,
  notifications,
  accounts,
  security,
  apps,
}

/** The names of the components in module `M` that take props `P`. */
type Taking<M, P> = { [K in keyof M]: M[K] extends ComponentType<P> ? K : never }[keyof M]

/** A section's component, `name` of the category module `load` imports. */
function from<M>(load: () => Promise<M>, name: Taking<M, object>): LazyExoticComponent<ComponentType> {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }))
}

/** An account section's component, as `from`. */
function fromAccount<M>(
  load: () => Promise<M>,
  name: Taking<M, AccountSectionProps>,
): LazyExoticComponent<ComponentType<AccountSectionProps>> {
  return lazy(async () => ({ default: (await load())[name] as ComponentType<AccountSectionProps> }))
}

const MAIL: readonly Feature[] = ['mail']
/** The mail client or MCP: where the app reads and sends mail at all. */
const SENDS: readonly Feature[] = ['mail', 'mcp']
const ANY: readonly Feature[] = ['mail', 'mcp', 'filters']

const keywords = (id: string): SectionBase['keywords'] => `settings.sections.${id}.keywords`

/** Every section of the settings, in page order. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: 'time-zone', category: 'general', scope: 'user', keywords: keywords('time-zone'), node: from(general, 'TimeZone') },
  { id: 'suggestions', category: 'general', scope: 'user', feature: ['filters'], keywords: keywords('suggestions'), node: from(general, 'Learning') },
  { id: 'appearance', category: 'appearance', scope: 'user', keywords: keywords('appearance'), node: from(appearance, 'Appearance') },
  { id: 'mark-read', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('mark-read'), node: from(reading, 'MarkRead') },
  { id: 'conversations', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('conversations'), node: from(reading, 'Conversations') },
  { id: 'tags', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('tags'), node: from(reading, 'Tags') },
  { id: 'remote-senders', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('remote-senders'), node: from(reading, 'RemoteImages') },
  { id: 'text-senders', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('text-senders'), node: from(reading, 'ReadAsText') },
  { id: 'offline-mail', category: 'reading', scope: 'user', feature: MAIL, keywords: keywords('offline-mail'), node: from(reading, 'OfflineMail') },
  { id: 'saved-texts', category: 'writing', scope: 'user', feature: MAIL, keywords: keywords('saved-texts'), node: from(writing, 'SavedTexts') },
  { id: 'undo-send', category: 'writing', scope: 'user', feature: MAIL, keywords: keywords('undo-send'), node: from(writing, 'UndoSend') },
  { id: 'mail-links', category: 'writing', scope: 'user', feature: MAIL, keywords: keywords('mail-links'), available: canHandleMailLinks, node: from(writing, 'MailLinks') },
  { id: 'limits', category: 'writing', scope: 'user', feature: SENDS, keywords: keywords('limits'), node: from(writing, 'Limits') },
  { id: 'notifications', category: 'notifications', scope: 'user', feature: MAIL, keywords: keywords('notifications'), node: from(notifications, 'Notifications') },
  { id: 'accounts', category: 'accounts', scope: 'user', keywords: keywords('accounts'), node: from(accounts, 'AccountsList') },
  { id: 'handled-order', category: 'accounts', scope: 'user', feature: ['mail', 'filters'], keywords: keywords('handled-order'), node: from(accounts, 'HandledOrder') },
  { id: 'index-age', category: 'accounts', scope: 'user', feature: MAIL, keywords: keywords('index-age'), node: from(accounts, 'IndexAge') },
  { id: 'account-identity', category: 'accounts', scope: 'account', keywords: keywords('account-identity'), node: fromAccount(accounts, 'AccountIdentity') },
  { id: 'signatures', category: 'accounts', scope: 'account', feature: SENDS, keywords: keywords('signatures'), node: fromAccount(accounts, 'Signatures') },
  { id: 'account-server', category: 'accounts', scope: 'account', keywords: keywords('account-server'), node: fromAccount(accounts, 'AccountServer') },
  { id: 'account-run-filters', category: 'accounts', scope: 'account', feature: ['filters'], keywords: keywords('account-run-filters'), node: fromAccount(accounts, 'AccountRunFilters') },
  { id: 'account-handled', category: 'accounts', scope: 'account', feature: ['mail', 'filters'], keywords: keywords('account-handled'), node: fromAccount(accounts, 'AccountHandledMark') },
  { id: 'index', category: 'accounts', scope: 'account', feature: MAIL, keywords: keywords('index'), node: fromAccount(accounts, 'IndexedFolders') },
  { id: 'vacation', category: 'accounts', scope: 'account', feature: MAIL, keywords: keywords('vacation'), node: fromAccount(accounts, 'Vacation') },
  { id: 'account-quota', category: 'accounts', scope: 'account', keywords: keywords('account-quota'), node: fromAccount(accounts, 'AccountQuota') },
  { id: 'password', category: 'security', scope: 'user', keywords: keywords('password'), available: ({ passwords, hasPassword }) => passwords === true && hasPassword, node: from(security, 'Password') },
  { id: 'linked-sign-in', category: 'security', scope: 'user', keywords: keywords('linked-sign-in'), available: ({ sso, linkedSignIns }) => sso || linkedSignIns > 0, node: from(security, 'LinkedSignIns') },
  { id: 'sessions', category: 'security', scope: 'user', keywords: keywords('sessions'), node: from(security, 'SignedInSessions') },
  { id: 'connected-apps', category: 'apps', scope: 'user', feature: ['mcp'], keywords: keywords('connected-apps'), node: from(apps, 'Connected') },
  { id: 'api-tokens', category: 'apps', scope: 'user', feature: ANY, keywords: keywords('api-tokens'), node: from(apps, 'Tokens') },
  { id: 'your-data', category: 'apps', scope: 'user', feature: ANY, keywords: keywords('your-data'), node: from(apps, 'Data') },
]

/** A section's name, its key in `common` (beside its `keywords`). */
export function sectionTitle(section: Pick<SettingsSection, 'id'>): `settings.sections.${string}.title` {
  return `settings.sections.${section.id}.title`
}

/** Whether an instance running `features` offers `section`. */
function sectionOffered(section: SettingsSection, features: ReadonlySet<Feature>): boolean {
  return section.feature === undefined || section.feature.some((feature) => features.has(feature))
}

/** The sections offered, in page order: those of one category, or of every one. */
export function offeredSections(features: ReadonlySet<Feature>, category?: SettingsCategory): SettingsSection[] {
  return SETTINGS_SECTIONS.filter(
    (section) => (category === undefined || section.category === category) && sectionOffered(section, features),
  )
}

/** The categories with a section offered, in menu order. */
export function offeredCategories(features: ReadonlySet<Feature>): SettingsCategory[] {
  const offered = new Set(offeredSections(features).map((section) => section.category))
  return SETTINGS_CATEGORIES.filter((category) => offered.has(category))
}
