import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronsUpDown, ListOrdered } from 'lucide-react'

import { ALL_ACCOUNTS, type RuleSet, type RuleSetListed } from '@/api/filters.ts'
import { Menu } from '@/components/ui/menu.tsx'
import { MD_QUERY, useMediaQuery } from '@/lib/media-query.ts'
import { cn } from '@/lib/utils.ts'

import { folderLabel, isInbox } from './describe.ts'
import { FILTERS_NS } from './i18n.ts'

/**
 * The rule sets on the same folder as `ruleSet`, itself among them, oldest first, the order the
 * automatic ones run in when woken together: an account's INBOX takes the rule sets for all
 * accounts too, and those take one another; any folder takes those on chosen folders choosing it.
 * None for a rule set on chosen folders. Not numbered: a disabled or manual one does not run in
 * its place. Each links to its page, `ruleSet` marked as the current one. Shown only when there are
 * others; on a phone, a button opening them as a menu (a sheet), titled short, its name saying the
 * rest. `listed` (`loadSiblings`, in `siblings.ts`) failed to load, it is left out.
 */
export function RuleSetSiblings({ ruleSet, listed }: { ruleSet: RuleSet; listed: readonly RuleSetListed[] | null }): ReactElement | null {
  const { t } = useTranslation(FILTERS_NS)
  const owner = ruleSet.account_id
  const inbox = isInbox(ruleSet.folder)
  const desktop = useMediaQuery(MD_QUERY, true)
  // One on chosen folders runs among each folder's own: no one list of them.
  if (listed === null || ruleSet.sources !== null) {
    return null
  }
  const folder = folderLabel(ruleSet.folder)
  const sameFolder = (other: RuleSet): boolean =>
    other.sources !== null
      ? other.sources.some(
          (source) => source.account_id === owner && (inbox ? isInbox(source.folder) : folderLabel(source.folder) === folder),
        )
      : other.account_id === ALL_ACCOUNTS
        ? inbox
        : folderLabel(other.folder) === folder
  const siblings: RuleSet[] = [
    ...listed.filter((other) => other.id !== ruleSet.id && sameFolder(other)),
    // Itself as it now stands: renamed since the list was read, say.
    ruleSet,
  ].sort((a, b) => a.id - b.id)
  if (siblings.length < 2) {
    return null
  }
  const label = t('filters.siblings.label', { folder })
  const name = (other: RuleSet): string =>
    other.account_id === ALL_ACCOUNTS && owner !== ALL_ACCOUNTS ? t('filters.siblings.allAccounts', { name: other.name }) : other.name
  return desktop ? (
    <nav aria-label={label} className="flex flex-col gap-2">
      <p aria-hidden="true" className="text-sm text-muted-foreground">
        {label}
      </p>
      <ol className="flex flex-wrap gap-2">
        {siblings.map((other) => {
          const current = other.id === ruleSet.id
          return (
            <li key={other.id}>
              <Link
                to="/filters/$ruleSetId"
                params={{ ruleSetId: String(other.id) }}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm',
                  current ? 'border-primary bg-accent font-medium' : 'hover:bg-accent',
                  !other.enabled && !current && 'text-muted-foreground',
                )}
              >
                {name(other)}
                {!other.enabled && <span className="sr-only">{`, ${t('filters.ruleSet.isDisabled')}`}</span>}
              </Link>
            </li>
          )
        })}
      </ol>
    </nav>
  ) : (
    <SiblingsMenu label={label} siblings={siblings} current={ruleSet.id} folder={folder} name={name} />
  )
}

function SiblingsMenu({
  label,
  siblings,
  current,
  folder,
  name,
}: {
  label: string
  siblings: RuleSet[]
  current: number
  folder: string
  name: (ruleSet: RuleSet) => string
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const navigate = useNavigate()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const position = siblings.findIndex((other) => other.id === current) + 1
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          const target = event.currentTarget
          setAnchor((open) => (open === null ? target : null))
        }}
        className="flex min-h-11 items-center gap-2 self-start rounded-md border px-3 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ListOrdered aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        {t('filters.siblings.button', { position, count: siblings.length, folder })}
        <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {anchor !== null && (
        <Menu
          label={label}
          heading={t('filters.siblings.heading', { folder })}
          anchor={anchor}
          onClose={() => {
            setAnchor(null)
          }}
          items={siblings.map((other) => ({
            id: String(other.id),
            label: [
              other.id === current ? t('filters.siblings.current', { name: name(other) }) : name(other),
              ...(other.enabled ? [] : [t('filters.ruleSet.isDisabled')]),
            ].join(' · '),
            icon: null,
            onSelect: () => {
              if (other.id !== current) {
                void navigate({ to: '/filters/$ruleSetId', params: { ruleSetId: String(other.id) } })
              }
            },
          }))}
        />
      )}
    </>
  )
}
