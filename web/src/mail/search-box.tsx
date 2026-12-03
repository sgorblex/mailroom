import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account, AccountId } from '@/api/accounts.ts'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'

import { MAIL_NS } from './i18n.ts'
import { useListedFolders } from './queries.ts'
import { accept, completing, suggestions, type FolderChoice, type Suggestion } from './search-complete.ts'

/**
 * The search box, completing the term at the caret as WAI-ARIA's combobox with a list: keys as a
 * prefix of one is typed (and `OR`), the values of `is:` and `has:`, the folders of `folderAccounts`
 * after `in:` (from the folders already listed, read when not yet) and the accounts after
 * `account:` (both only where the syntax takes them, and while `scopeTerms`). Arrows move through
 * the suggestions, Enter or Tab takes the one chosen (a tap too), Enter without one searches and
 * closes them, Escape closes them and leaves the line as it is; focus stays in the box
 * throughout. Keys an input method composes with are its own.
 */
export function SearchBox({
  ref,
  line,
  onLine,
  accounts,
  folderAccounts,
  label,
  placeholder,
  describedBy,
  invalid,
  scopeTerms = true,
}: {
  ref: RefObject<HTMLInputElement | null>
  line: string
  onLine: (line: string) => void
  accounts: Account[]
  /** The accounts whose folders `in:` offers. */
  folderAccounts: readonly AccountId[]
  label: string
  placeholder: string
  describedBy: string | undefined
  invalid: boolean
  /** Whether `in:` and `account:` are offered: not while the folders are chosen elsewhere. */
  scopeTerms?: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const listId = useId()
  const [caret, setCaret] = useState(line.length)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  // Where the caret goes once a suggestion taken is in the box.
  const placeCaret = useRef<number | null>(null)

  const at = completing(line, caret, scopeTerms)
  const listed = useListedFolders(folderAccounts, open && at?.key === 'in')
  const folders: FolderChoice[] =
    at?.key === 'in'
      ? folderAccounts.flatMap((id) => {
          const account = accounts.find((each) => each.id === id)
          return account === undefined
            ? []
            : (listed(id) ?? []).filter((folder) => folder.selectable).map((folder) => ({ path: folder.path, account }))
        })
      : []
  const offered = at === null ? [] : suggestions(at, accounts, folders)
  const shown = open && offered.length > 0
  const chosen = shown && active >= 0 && active < offered.length ? active : -1

  useLayoutEffect(() => {
    const place = placeCaret.current
    if (place !== null) {
      placeCaret.current = null
      ref.current?.setSelectionRange(place, place)
    }
  })

  useLayoutEffect(() => {
    // The option chosen kept in view (the list, positioned, is its offset parent).
    const list = document.getElementById(listId)
    const option = chosen < 0 ? null : document.getElementById(`${listId}-${String(chosen)}`)
    if (list !== null && option !== null) {
      const bottom = option.offsetTop + option.offsetHeight
      if (option.offsetTop < list.scrollTop) {
        list.scrollTop = option.offsetTop
      } else if (bottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = bottom - list.clientHeight
      }
    }
  }, [chosen, listId])

  function take(suggestion: Suggestion): void {
    if (at === null) {
      return
    }
    const next = accept(line, at, suggestion)
    placeCaret.current = next.caret
    setCaret(next.caret)
    setActive(-1)
    onLine(next.line)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    // A key that composes text (an input method's), which is not ours: Enter there ends the word.
    // Safari ends composing before its keydown, which then only keyCode 229 tells.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return
    }
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (offered.length === 0) {
          return
        }
        event.preventDefault()
        setOpen(true)
        // Alt opens the list without choosing.
        if (event.altKey && !shown) {
          return
        }
        const step = event.key === 'ArrowDown' ? 1 : -1
        setActive(chosen < 0 ? (step > 0 ? 0 : offered.length - 1) : (chosen + step + offered.length) % offered.length)
        return
      }
      case 'Enter':
      case 'Tab': {
        const suggestion = chosen >= 0 ? offered[chosen] : undefined
        if (suggestion !== undefined && !event.shiftKey) {
          event.preventDefault()
          take(suggestion)
        } else if (event.key === 'Enter') {
          // The search goes: the list goes with it.
          setOpen(false)
          setActive(-1)
        }
        return
      }
      case 'Escape':
        if (shown) {
          // Not the search field's own clearing, nor the page's Escape.
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          setActive(-1)
        }
        return
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <Input
        ref={ref}
        type="search"
        name="q"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={chosen >= 0 ? `${listId}-${String(chosen)}` : undefined}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={line}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(event) => {
          setCaret(event.target.selectionStart ?? event.target.value.length)
          setOpen(true)
          setActive(-1)
          onLine(event.target.value)
        }}
        onSelect={(event) => {
          const now = event.currentTarget.selectionStart ?? line.length
          if (now !== caret) {
            setCaret(now)
            setActive(-1)
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setOpen(false)
          setActive(-1)
        }}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={t('search.complete.label')}
        hidden={!shown}
        // Below the box, short enough to leave it and a phone's keyboard in view.
        className="absolute inset-x-0 top-full z-30 mt-1 max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
      >
        {offered.map((suggestion, index) => (
          // Focus stays in the box: the option is chosen by pointer, the keys act through the box.
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events
          <li
            key={suggestion.insert}
            id={`${listId}-${String(index)}`}
            role="option"
            aria-selected={index === chosen}
            className={cn(
              'flex min-h-10 cursor-default items-center gap-3 rounded-sm px-2 text-sm md:min-h-8 pointer-coarse:min-h-11',
              index === chosen && 'bg-accent text-accent-foreground',
            )}
            onMouseDown={(event) => {
              event.preventDefault()
            }}
            onClick={() => {
              take(suggestion)
            }}
          >
            <code className="shrink-0 font-mono text-xs">{suggestion.syntax}</code>
            {' '}
            <span className="min-w-0 truncate text-muted-foreground">
              {'text' in suggestion.label ? suggestion.label.text : t(suggestion.label.key, suggestion.label.options)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
