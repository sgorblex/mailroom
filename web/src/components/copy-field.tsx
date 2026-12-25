import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'

/** A text to copy: read-only, selected on focus, with a Copy button. */
export function CopyField({
  label,
  value,
  hint,
  focusOnShow = false,
  children,
}: {
  label: string
  value: string
  hint: ReactNode
  /** Focuses the text as it shows, when showing it answers what the user just did. */
  focusOnShow?: boolean
  /** Buttons after Copy. */
  children?: ReactNode
}): ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (focusOnShow) {
      field.current?.focus()
    }
  }, [focusOnShow])

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value)
      setNotice(t('copyField.copied'))
    } catch {
      // No clipboard (plain HTTP, or refused): selected, for the user to copy.
      field.current?.focus()
      field.current?.select()
      setNotice(t('copyField.failed'))
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        ref={field}
        readOnly
        autoComplete="off"
        spellCheck={false}
        className="font-mono"
        aria-describedby={`${id}-hint`}
        value={value}
        onFocus={(event) => {
          event.target.select()
        }}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void copy()}>
          {t('copyField.copy')}
        </Button>
        {children}
      </div>
      <p role="status" className="text-sm empty:hidden">
        {notice}
      </p>
    </div>
  )
}
