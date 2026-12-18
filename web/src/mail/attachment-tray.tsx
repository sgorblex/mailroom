import { useEffect, useId, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Paperclip, Pencil, X } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'

import { itemName, itemSize, MAX_FILES, newNameOf, uploadProblem, type TrayItem } from './compose-form.ts'
import { formatSize } from './format.ts'
import { MAIL_NS } from './i18n.ts'

/** The name's field in place of the name: Enter or leaving it keeps what it says, Escape does not. */
function NameInput({ name: current, onDone }: { name: string; onDone: (name: string | null) => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  // As it was when the field opened: a save meanwhile may write it otherwise.
  const [name] = useState(current)
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    // All but the extension, which says what the file is.
    const dot = name.lastIndexOf('.')
    input.current?.focus()
    input.current?.setSelectionRange(0, dot > 0 ? dot : name.length)
  }, [name])

  function finish(value: string | null): void {
    // Enter takes the field away, which blurs it too.
    if (!done.current) {
      done.current = true
      onDone(value === name ? null : value)
    }
  }

  return (
    <Input
      ref={input}
      type="text"
      className="h-7 min-w-0 flex-1"
      aria-label={t('compose.attachmentName', { name })}
      defaultValue={name}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') {
          return
        }
        event.stopPropagation()
        // An input method's own Enter or Escape is about what it is composing.
        if (!event.nativeEvent.isComposing) {
          event.preventDefault()
          finish(event.key === 'Enter' ? event.currentTarget.value : null)
        }
      }}
      onBlur={(event) => {
        finish(event.currentTarget.value)
      }}
    />
  )
}

/**
 * What the draft attaches: files to upload and parts it keeps. Limits are said before any upload.
 * `fixed`: what a designed draft carries, listed only. `picker`: its file input, for an Attach
 * button elsewhere.
 */
export function AttachmentTray({
  items,
  inline,
  maxMb,
  fixed = false,
  picker,
  onAdd,
  onRename,
  onRemove,
}: {
  items: TrayItem[]
  /** The images the body shows, which count towards the limits too. */
  inline: TrayItem[]
  maxMb: number
  fixed?: boolean
  /** The file input, opened by an Attach button elsewhere: the tray shows none of its own then. */
  picker?: RefObject<HTMLInputElement | null>
  onAdd: (files: File[]) => void
  onRename: (item: TrayItem, name: string) => void
  onRemove: (item: TrayItem) => void
}): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const id = useId()
  const errorId = useId()
  const [error, setError] = useState<string | null>(null)
  /** The id of the item whose name is being changed. */
  const [renaming, setRenaming] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const ownInput = useRef<HTMLInputElement>(null)
  const input = picker ?? ownInput

  function endRename(item: TrayItem, typed: string | null): void {
    setRenaming(null)
    const name = typed === null ? null : newNameOf(item, typed)
    if (name !== null) {
      onRename(item, name)
    }
    // The button comes back with the next render; a click elsewhere has taken the focus already.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        list.current?.querySelector<HTMLElement>(`[data-rename="${CSS.escape(item.id)}"]`)?.focus()
      }
    })
  }

  function add(files: File[]): void {
    const problem = uploadProblem([...items, ...inline], files, maxMb)
    if (problem === 'count') {
      setError(t('compose.tooManyFiles', { count: MAX_FILES }))
    } else if (problem === 'size') {
      setError(t('compose.attachmentsTooLarge', { limit: maxMb }))
    } else {
      setError(null)
      onAdd(files)
    }
    // The same file can be chosen again, after removing it.
    if (input.current !== null) {
      input.current.value = ''
    }
  }

  return (
    <section aria-label={t('attachments.label')} className="flex flex-col gap-2">
      {items.length > 0 && (
        <ul ref={list} className="flex flex-col divide-y rounded-lg border">
          {items.map((item) => {
            const name = itemName(item) === '' ? t('attachments.unnamed') : itemName(item)
            return (
              <li key={item.id} className="flex items-center gap-2 p-2 text-sm">
                <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                {renaming === item.id ? (
                  <NameInput
                    name={itemName(item)}
                    onDone={(value) => {
                      endRename(item, value)
                    }}
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                )}
                <span className="shrink-0 text-xs text-muted-foreground">{formatSize(i18n.language, itemSize(item))}</span>
                {!fixed && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-rename={item.id}
                    aria-label={t('compose.renameAttachment', { name })}
                    onClick={() => {
                      setRenaming(item.id)
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                )}
                {!fixed && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('compose.removeAttachment', { name })}
                    onClick={() => {
                      onRemove(item)
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {!fixed && (
        <div>
          <input
            ref={input}
            id={id}
            type="file"
            multiple
            // Opened by the Attach button elsewhere: not a stop of its own on the way through the form.
            tabIndex={picker === undefined ? undefined : -1}
            aria-label={picker === undefined ? undefined : t('compose.attach')}
            className="peer sr-only"
            aria-describedby={error === null ? undefined : errorId}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              if (files.length > 0) {
                add(files)
              }
            }}
          />
          <label
            htmlFor={id}
            hidden={picker !== undefined}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm font-medium hover:bg-accent peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring"
          >
            <Paperclip aria-hidden="true" className="size-4" />
            {t('compose.attach')}
          </label>
        </div>
      )}
      {error !== null && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
