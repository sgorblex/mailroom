import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'

import { cn } from '@/lib/utils.ts'

import { matchesFolder, type FolderOption } from './folder-options.ts'

/**
 * One searchable folder picker (the ARIA combobox pattern): a search box over the list of
 * `options`, which narrows as the user types, ↑ ↓ moving the highlight and Enter choosing it, a tap
 * or a click choosing any. With `checked` it picks several: each choice toggles its option, shown
 * ticked, and the list stays. Takes what height its frame gives it, the list scrolling inside: a
 * full-screen sheet on a phone, a dropdown or a dialog elsewhere. The search box takes focus.
 */
export function FolderSearch({
  label,
  options,
  onChoose,
  checked,
  initial,
  disabled = false,
  className,
}: {
  /** Names the list (and the search box, "Search …"). */
  label: string
  options: readonly FolderOption[]
  onChoose: (option: FolderOption) => void
  checked?: ReadonlySet<string>
  /** The option highlighted first (a folder a drop chose), else the first. */
  initial?: string
  disabled?: boolean
  className?: string
}): ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState(() => Math.max(0, options.findIndex((option) => option.id === initial)))
  const shown = query.trim() === '' ? options : options.filter((option) => matchesFolder(option, query.trim()))
  const at = Math.min(highlighted, shown.length - 1)
  const active = shown[at]
  const optionId = (index: number): string => `${id}-option-${String(index)}`

  useEffect(() => {
    const around = input.current?.closest('dialog, [role="dialog"]')
    const was = document.activeElement
    // Shown by a choice made in its own frame (an account picked above it): focus stays on that choice.
    if (around != null && was !== null && was !== document.body && around.contains(was)) {
      return
    }
    input.current?.focus()
    // A modal frame opening around it puts focus on its first control once shown: back here.
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [])
  useEffect(() => {
    const option = at >= 0 ? document.getElementById(optionId(at)) : null
    // Not in every DOM (jsdom has none).
    if (option !== null && typeof (option as Partial<HTMLElement>).scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the id is stable
  }, [at])

  function choose(option: FolderOption | undefined): void {
    if (option !== undefined && !disabled) {
      onChoose(option)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    const page = Math.max(1, Math.floor((list.current?.clientHeight ?? 0) / 40))
    const move = (to: number): void => {
      event.preventDefault()
      setHighlighted(Math.max(0, Math.min(shown.length - 1, to)))
    }
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1)
        break
      case 'ArrowUp':
        move(at - 1)
        break
      case 'PageDown':
        move(at + page)
        break
      case 'PageUp':
        move(at - page)
        break
      case 'Enter':
        event.preventDefault()
        choose(active)
        break
      case 'Escape':
        // Clears the search first; on an empty one, closes the picker (its frame's).
        if (query !== '') {
          event.preventDefault()
          event.stopPropagation()
          setQuery('')
          setHighlighted(0)
        }
        break
    }
  }

  return (
    <div className={cn('flex min-h-0 flex-col gap-2', className)}>
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label={t('folderSearch.search', { label })}
        aria-controls={shown.length === 0 ? undefined : `${id}-list`}
        aria-expanded={shown.length > 0}
        aria-autocomplete="list"
        aria-activedescendant={active === undefined ? undefined : optionId(at)}
        placeholder={t('folderSearch.placeholder')}
        value={query}
        spellCheck={false}
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-form-type="other"
        className="h-9 w-full shrink-0 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring pointer-coarse:h-11"
        onChange={(event) => {
          setQuery(event.target.value)
          setHighlighted(0)
        }}
        onKeyDown={onKeyDown}
      />
      <p role="status" className="sr-only">
        {query.trim() === '' ? '' : t('folderSearch.count', { count: shown.length })}
      </p>
      {shown.length === 0 ? (
        <p className="px-2 text-sm text-muted-foreground">{t('folderSearch.none')}</p>
      ) : (
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label={label}
          aria-multiselectable={checked === undefined ? undefined : true}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {shown.map((option, index) => {
            const ticked = checked?.has(option.id)
            return (
              // Keyboard use goes through the search box (aria-activedescendant); the option is clicked or tapped.
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <li
                key={option.id}
                id={optionId(index)}
                role="option"
                aria-selected={checked === undefined ? index === at : ticked}
                aria-disabled={disabled || undefined}
                title={option.title ?? option.id}
                className={cn(
                  'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm pointer-coarse:min-h-11',
                  index === at && 'bg-accent text-accent-foreground',
                  disabled && 'opacity-50',
                )}
                onMouseMove={() => {
                  if (index !== at) {
                    setHighlighted(index)
                  }
                }}
                onClick={() => {
                  setHighlighted(index)
                  choose(option)
                }}
              >
                {checked !== undefined && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded-sm border',
                      ticked === true && 'border-primary bg-primary text-primary-foreground',
                    )}
                  >
                    {ticked === true && <Check className="size-3" />}
                  </span>
                )}
                <span className="min-w-0 truncate">{option.label}</span>
                {option.within !== undefined && <span className="min-w-0 truncate text-xs text-muted-foreground">{option.within}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
