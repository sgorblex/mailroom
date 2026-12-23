import { useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactElement, type Ref } from 'react'
import { useCombobox } from 'downshift'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'

import type { MailAddress, SuggestedAddress } from '@/api/mail.ts'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'

import { useAddressSuggestions } from './address-suggestions.ts'
import { MAIL_NS } from './i18n.ts'
import { RECIPIENT_TYPE, RecipientChip, type RecipientMove } from './recipient-chip.tsx'
import { commitTyped, parseRecipients, recipientText, withRecipients } from './recipients.ts'

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (typeof ref === 'function') {
    ref(node)
  } else if (ref) {
    ref.current = node
  }
}

export interface Typed {
  text: string
  /** What is left in the field is no address it can take. */
  invalid: boolean
}

/**
 * A recipient field: committed addresses are chips, and only those are the draft's. What is typed
 * stays apart until it is committed, by a separator, Enter or leaving the field, so an address
 * half typed cannot fail an autosave. As the user types, a combobox suggests addresses from the
 * mail index (arrows to move, Enter or Tab to pick one as a chip, Escape to close the list).
 * A chip moves to another field from its menu or by a drag, which this field takes while `onDropped`
 * is given; edited, it is typed text again.
 */
export function RecipientInput({
  field,
  label,
  value,
  typed,
  onChange,
  onTyped,
  disabled,
  movesOf,
  onDrag,
  onDropped,
  ref,
}: {
  /** Names its list for the composer, which finds a moved chip in it. */
  field: string
  label: string
  value: MailAddress[]
  typed: Typed
  onChange: (value: MailAddress[]) => void
  onTyped: (typed: Typed) => void
  disabled: boolean
  movesOf: (address: MailAddress) => RecipientMove[]
  /** One of its chips is being dragged, or none any more. */
  onDrag: (address: MailAddress | null) => void
  /** Takes the chip being dragged; `null` while there is none it can take. */
  onDropped: (() => void) | null
  ref?: Ref<HTMLInputElement>
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  const labelId = useId()
  const errorId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const suggestions = useAddressSuggestions(typed.text, value)

  function commit(text: string): void {
    const result = commitTyped(value, text)
    if (result.list.length !== value.length) {
      onChange(result.list)
    }
    onTyped({ text: result.text, invalid: result.invalid })
  }

  /** `address` back into the field as text, after whatever is typed there that is no address yet. */
  function edit(address: MailAddress): void {
    const rest = commitTyped(value.filter((each) => each !== address), typed.text)
    flushSync(() => {
      onChange(rest.list)
      onTyped({ text: [rest.text, recipientText(address)].filter((text) => text !== '').join(', '), invalid: false })
    })
    input.current?.focus()
    input.current?.setSelectionRange(input.current.value.length, input.current.value.length)
  }

  function onDragOver(event: DragEvent): void {
    if (onDropped !== null && event.dataTransfer.types.includes(RECIPIENT_TYPE)) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setOver(true)
    }
  }

  function pick(item: SuggestedAddress): void {
    const { list, over } = withRecipients(value, [{ name: item.name, address: item.address }])
    if (list.length !== value.length) {
      onChange(list)
    }
    onTyped(over.length > 0 ? { text: item.address, invalid: true } : { text: '', invalid: false })
  }

  const { isOpen, highlightedIndex, getInputProps, getMenuProps, getItemProps, selectItem } = useCombobox<SuggestedAddress>({
    items: suggestions,
    inputId: id,
    labelId,
    itemToString: (item) => item?.address ?? '',
    itemToKey: (item) => item?.address,
    inputValue: typed.text,
    selectedItem: null,
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem !== null) {
        pick(selectedItem)
      }
    },
    stateReducer: (state, { type, changes }) => {
      // Leaving the field commits what was typed, never the highlighted suggestion.
      if (type === useCombobox.stateChangeTypes.InputBlur) {
        return { ...changes, selectedItem: state.selectedItem }
      }
      return changes
    },
  })
  const open = isOpen && suggestions.length > 0

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    const highlighted = open ? suggestions[highlightedIndex] : undefined
    if (highlighted !== undefined && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      Object.assign(event.nativeEvent, { preventDownshiftDefault: true })
      selectItem(highlighted)
    } else if (event.key === 'Escape' && open) {
      // Closes the list only, not what holds the composer.
      event.preventDefault()
      event.stopPropagation()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      commit(typed.text)
    } else if (event.key === 'Backspace' && typed.text === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    } else if ((event.key === ',' || event.key === ';') && parseRecipients(typed.text).invalid.length === 0) {
      // Else it may be the comma of a quoted name, still being typed.
      event.preventDefault()
      commit(typed.text)
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>): void {
    const pasted = event.clipboardData.getData('text')
    if (/[,;\n]/.test(pasted)) {
      event.preventDefault()
      commit(`${typed.text}${pasted}`)
    }
  }

  const { ref: comboboxRef, ...inputProps } = getInputProps({
    onChange: (event) => {
      onTyped({ text: event.currentTarget.value, invalid: false })
    },
    onKeyDown,
    onPaste,
    onBlur: () => {
      commit(typed.text)
    },
  })

  return (
    <div
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setOver(false)
        }
      }}
      onDrop={(event) => {
        setOver(false)
        if (onDropped !== null && event.dataTransfer.types.includes(RECIPIENT_TYPE)) {
          event.preventDefault()
          onDropped()
        }
      }}
      className={cn(
        'flex flex-col gap-1 rounded-md',
        onDropped !== null && 'outline-2 outline-offset-4 outline-dashed outline-border',
        onDropped !== null && over && 'bg-accent outline-ring',
      )}
    >
      <label id={labelId} htmlFor={id} className="text-sm text-muted-foreground">
        {label}
      </label>
      {value.length > 0 && (
        <ul data-recipients={field} aria-label={t('compose.recipientsOf', { field: label })} className="flex flex-wrap gap-1">
          {value.map((address) => (
            <RecipientChip
              key={address.address}
              address={address}
              moves={movesOf(address)}
              disabled={disabled}
              onEdit={() => {
                edit(address)
              }}
              onRemove={() => {
                onChange(value.filter((each) => each !== address))
              }}
              onDrag={(dragging) => {
                onDrag(dragging ? address : null)
              }}
            />
          ))}
        </ul>
      )}
      <div className="relative">
        <Input
          {...inputProps}
          ref={(node) => {
            assignRef(comboboxRef, node)
            input.current = node
            assignRef(ref, node)
          }}
          type="text"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={typed.invalid}
          aria-describedby={typed.invalid ? errorId : undefined}
        />
        <ul
          {...getMenuProps({ 'aria-label': t('compose.suggestions', { field: label }), 'aria-labelledby': undefined })}
          className={cn(
            'absolute top-full right-0 left-0 z-20 mt-1 max-h-72 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md',
            !open && 'hidden',
          )}
        >
          {open &&
            suggestions.map((item, index) => (
              <li
                key={item.address}
                {...getItemProps({
                  item,
                  index,
                  // The field keeps the focus: a click picks, it does not commit what was typed.
                  onMouseDown: (event) => {
                    event.preventDefault()
                  },
                })}
                className={cn(
                  'flex cursor-default flex-col rounded-sm px-2 py-1.5 text-sm',
                  index === highlightedIndex && 'bg-accent text-accent-foreground',
                )}
              >
                {item.name !== '' && <span className="truncate">{item.name}</span>}
                <span className={cn('truncate', item.name !== '' && 'text-xs text-muted-foreground')}>{item.address}</span>
              </li>
            ))}
        </ul>
      </div>
      {typed.invalid && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {t('compose.invalidRecipient')}
        </p>
      )}
    </div>
  )
}
