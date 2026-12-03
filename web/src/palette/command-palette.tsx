import { useId, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useCombobox } from 'downshift'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

import { useKeyboardInset } from '@/lib/keyboard-inset.ts'
import { usePhoneAtOpen } from '@/lib/media-query.ts'
import { cn } from '@/lib/utils.ts'
import { useBackCloses } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'

import { useAppPaletteItems } from './app-items.ts'
import { matchItems, PALETTE_GROUPS, storedRecents, storeRecent, type PaletteItem } from './palette.ts'
import type { PaletteEntries } from './palette-context.ts'
import type { SignOutEntry } from './palette-host.tsx'

/**
 * The command palette (Ctrl/⌘+K): a combobox over the app's entries (`useAppPaletteItems`) and
 * those the page shown gives (`entries`), under their groups' headings. Its words match the
 * labels, details and keywords by the start of a word, else anywhere; on no query it lists the
 * recent choices first. An entry that cannot run now is listed greyed out with the reason, which
 * is its description, and choosing it does nothing. On a phone (as the window was when it opened)
 * it fills the screen, with a Close button, and Back closes it; a choice runs once the palette's
 * history entry is gone, so a dialog it opens has its own.
 */
export function CommandPalette({
  entries,
  signOut,
  onFailure,
  onClose,
}: {
  entries: PaletteEntries
  signOut: SignOutEntry | undefined
  onFailure: (message: string) => void
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation()
  const given = useSyncExternalStore(entries.subscribe, entries.snapshot)
  const items = [...given, ...useAppPaletteItems(signOut, onFailure)]
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  // Read once: choosing an item, the only change to them, closes the palette.
  const [recents] = useState(storedRecents)
  const groupId = useId()
  const phone = usePhoneAtOpen()
  // What a choice runs comes after the history entry Back closes the palette with, on a phone.
  const close = useBackCloses(onClose, phone)
  // Full screen on a phone, down to the on-screen keyboard, so that the results stay above it.
  const keyboard = useKeyboardInset()

  const groups = paletteGroups(items, query, recents)
  const options = groups.flatMap((group) => group.items)
  const last = options.length - 1

  const disabled = (item: PaletteItem | undefined): boolean => item?.disabledReason != null

  function choose(item: PaletteItem): void {
    if (disabled(item)) {
      return
    }
    storeRecent(item.id)
    close(() => {
      item.run()
    })
  }

  const { getInputProps, getMenuProps, getItemProps, highlightedIndex } = useCombobox<PaletteItem>({
    items: options,
    itemToString: (item) => item?.label ?? '',
    itemToKey: (item) => item?.id,
    isOpen: options.length > 0,
    inputValue: query,
    selectedItem: null,
    highlightedIndex: Math.min(highlighted, last),
    defaultHighlightedIndex: 0,
    onInputValueChange: ({ inputValue }) => {
      setQuery(inputValue)
    },
    onHighlightedIndexChange: ({ highlightedIndex: next }) => {
      setHighlighted(next)
    },
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem !== null) {
        choose(selectedItem)
      }
    },
    stateReducer: (state, { type, changes }) => {
      switch (type) {
        case useCombobox.stateChangeTypes.InputKeyDownPageUp:
          return { ...changes, highlightedIndex: 0 }
        case useCombobox.stateChangeTypes.InputKeyDownPageDown:
          return { ...changes, highlightedIndex: last }
        // A greyed-out entry stays highlighted, its reason read out, and is not chosen.
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          return disabled(changes.selectedItem ?? undefined) ? state : changes
        // Focus stays in the dialog: leaving the input, clicking it or moving the pointer off
        // the list neither chooses nor drops the highlighted option.
        case useCombobox.stateChangeTypes.InputBlur:
        case useCombobox.stateChangeTypes.InputClick:
        case useCombobox.stateChangeTypes.MenuMouseLeave:
          return state
        default:
          return changes
      }
    },
  })

  const starts = groups.map((_, at) => groups.slice(0, at).reduce((sum, group) => sum + group.items.length, 0))
  return (
    <Dialog
      label={t('palette.title')}
      onCancel={() => {
        close()
      }}
      size="lg"
      style={phone ? { height: `calc(100dvh - ${String(keyboard)}px)` } : undefined}
      className={cn(
        phone &&
          'm-0 max-h-none w-full max-w-none rounded-none border-0 pt-[calc(1rem+env(safe-area-inset-top))] pb-[env(safe-area-inset-bottom)]',
      )}
    >
      <div data-palette-full={phone ? '' : undefined} className="flex h-full w-full flex-col gap-2">
        <div className="flex items-center gap-2">
          <input
            {...getInputProps({
              'aria-label': t('palette.input'),
              onKeyDown: (event) => {
                // Escape closes the palette rather than clearing the query.
                if (event.key === 'Escape') {
                  Object.assign(event.nativeEvent, { preventDownshiftDefault: true })
                  event.preventDefault()
                  close()
                }
                // Home and End move the caret in the query, as in any text field.
                if (event.key === 'Home' || event.key === 'End') {
                  Object.assign(event.nativeEvent, { preventDownshiftDefault: true })
                }
              },
            })}
            // Not a credential field: keep password managers from offering to fill it.
            type="search"
            data-palette
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            placeholder={t('palette.placeholder')}
            spellCheck={false}
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring"
          />
          {phone && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 pointer-coarse:size-11"
              aria-label={t('palette.close')}
              onClick={() => {
                close()
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
        <ul {...getMenuProps({ 'aria-label': t('palette.results') })} className={cn('overflow-y-auto', phone ? 'min-h-0 flex-1' : 'max-h-80')}>
          {groups.map((group, groupAt) => (
            <li key={group.name} role="presentation">
              <div id={`${groupId}-${group.name}`} role="presentation" className="px-2 pt-2 text-xs font-medium text-muted-foreground">
                {t(`palette.groups.${group.name}`)}
              </div>
              <ul role="group" aria-labelledby={`${groupId}-${group.name}`}>
                {group.items.map((item, itemAt) => {
                  const index = (starts[groupAt] ?? 0) + itemAt
                  const reason = item.disabledReason ?? null
                  const reasonId = `${groupId}-${String(index)}-reason`
                  return (
                    <li
                      key={item.id}
                      {...getItemProps({
                        item,
                        index,
                        'aria-disabled': reason === null ? undefined : true,
                        'aria-describedby': reason === null ? undefined : reasonId,
                      })}
                      className={cn(
                        'flex cursor-default flex-col rounded-sm px-2 py-1.5 text-sm pointer-coarse:min-h-11 pointer-coarse:justify-center',
                        index === highlightedIndex && 'bg-accent text-accent-foreground',
                        reason !== null && 'text-muted-foreground',
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.detail !== undefined && (
                          <span className="truncate text-xs text-muted-foreground">{item.detail}</span>
                        )}
                        {item.shortcut !== undefined && (
                          <kbd className="rounded border bg-muted px-1.5 font-mono text-xs">{item.shortcut}</kbd>
                        )}
                      </span>
                      {reason !== null && (
                        <span id={reasonId} className="text-xs text-muted-foreground">
                          {reason}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
        </ul>
        {options.length === 0 && (
          <p role="status" className="px-2 text-sm text-muted-foreground">
            {t('palette.none')}
          </p>
        )}
      </div>
    </Dialog>
  )
}

/** The palette's groups for `query`, empty ones left out: the recent choices first when there is none. */
function paletteGroups(
  items: readonly PaletteItem[],
  query: string,
  recents: readonly string[],
): { name: (typeof PALETTE_GROUPS)[number]; items: PaletteItem[] }[] {
  const recentIds = query.trim() === '' ? recents : []
  const recent = recentIds.flatMap((id) => items.filter((item) => item.id === id))
  const rest = matchItems(
    items.filter((item) => !recentIds.includes(item.id)),
    query,
  )
  return PALETTE_GROUPS.map((name) => ({
    name,
    items: name === 'recent' ? recent : rest.filter((item) => item.group === name),
  })).filter((group) => group.items.length > 0)
}
