import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useCombobox } from 'downshift'

import { listAccounts } from '@/api/accounts.ts'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'
import { ACCOUNTS_KEY } from '@/mail/queries.ts'

import { sectionTitle, type SettingsSection } from './registry.ts'
import { placeWhere, searchPlaces, sectionPlaces, useAvailableSections, useOpenPlace, type SectionPlace } from './settings-search.ts'

/**
 * The search of the settings menu, a combobox (downshift's, as the command palette's) with a list
 * shown in the menu's place while something is typed: the sections offered and shown that it finds
 * (`searchPlaces`), an account section once per account, and how many, said as the list changes.
 * The first is highlighted, as what Enter opens, until the arrows move; a tap opens one too, and
 * Escape clears the box. The menu comes back once one is opened.
 */
export function SettingsSearch({
  sections,
  onSearching,
}: {
  /** The sections the instance offers this user. */
  sections: readonly SettingsSection[]
  onSearching: (searching: boolean) => void
}): ReactElement {
  const { t } = useTranslation()
  const statusId = useId()
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  const open = useOpenPlace()
  const searching = query.trim() !== ''
  const accounts = useQuery({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal) })
  const available = useAvailableSections(sections)
  const found = searchPlaces(sectionPlaces(available, accounts.data ?? []), query, t)
  // Other results (the accounts read, the query changed): the first is highlighted again.
  const foundKeys = found.map((place) => place.key).join('\n')
  const [shownKeys, setShownKeys] = useState(foundKeys)
  if (shownKeys !== foundKeys) {
    setShownKeys(foundKeys)
    setHighlighted(0)
  }

  function change(next: string): void {
    setQuery(next)
    onSearching(next.trim() !== '')
  }

  const { getInputProps, getMenuProps, getItemProps, highlightedIndex } = useCombobox<SectionPlace>({
    items: found,
    itemToString: (place) => (place === null ? '' : t(sectionTitle(place.section))),
    itemToKey: (place) => place?.key,
    isOpen: searching && found.length > 0,
    inputValue: query,
    selectedItem: null,
    highlightedIndex: Math.min(highlighted, found.length - 1),
    defaultHighlightedIndex: 0,
    onInputValueChange: ({ inputValue }) => {
      change(inputValue)
    },
    onHighlightedIndexChange: ({ highlightedIndex: next }) => {
      setHighlighted(next)
    },
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem !== null) {
        open(selectedItem)
      }
    },
    stateReducer: (state, { type, changes }) => {
      switch (type) {
        // Opening one clears the box, and the menu comes back.
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          return { ...changes, inputValue: '' }
        // Leaving the box, clicking it or moving the pointer off the list opens nothing.
        case useCombobox.stateChangeTypes.InputBlur:
        case useCombobox.stateChangeTypes.InputClick:
        case useCombobox.stateChangeTypes.MenuMouseLeave:
          return state
        default:
          return changes
      }
    },
  })

  return (
    <div role="search" className="flex flex-col gap-2">
      <Input
        {...getInputProps({
          'aria-label': t('settings.search.label'),
          'aria-describedby': statusId,
          onKeyDown: (event) => {
            if (event.key === 'Escape' && query !== '') {
              // The box's Escape, not the page's.
              Object.assign(event.nativeEvent, { preventDownshiftDefault: true })
              event.preventDefault()
              event.stopPropagation()
              change('')
            }
            // Home and End move the caret in the query, as in any text field.
            if (event.key === 'Home' || event.key === 'End') {
              Object.assign(event.nativeEvent, { preventDownshiftDefault: true })
            }
          },
        })}
        type="search"
        placeholder={t('settings.search.label')}
        spellCheck={false}
        className="max-md:h-11"
      />
      <p
        id={statusId}
        // Not a status role: the page's own statuses stay the only ones.
        aria-live="polite"
        className={cn('text-sm text-muted-foreground', (!searching || found.length > 0) && 'sr-only')}
      >
        {!searching ? '' : found.length === 0 ? t('settings.search.none') : t('settings.search.count', { count: found.length })}
      </p>
      <ul
        {...getMenuProps({ 'aria-label': t('settings.search.results') })}
        hidden={!searching || found.length === 0}
        className="flex flex-col gap-0.5"
      >
        {found.map((place, index) => (
          <li
            key={place.key}
            {...getItemProps({ item: place, index })}
            className={cn(
              'flex min-h-11 cursor-pointer flex-col justify-center rounded-md px-3 py-1.5 text-sm md:min-h-0',
              index === highlightedIndex && 'bg-accent text-accent-foreground',
            )}
          >
            <span className="font-medium">{t(sectionTitle(place.section))}</span>{' '}
            <span className="text-xs text-muted-foreground">{placeWhere(place, t)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
