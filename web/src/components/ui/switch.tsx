import type { ComponentProps, ReactElement } from 'react'

import { cn } from '@/lib/utils'

/** An on/off button (`role="switch"`); name it with `aria-label` or a `<label>`. */
export function Switch({
  checked,
  onCheckedChange,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'onClick' | 'role'> & {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => {
        onCheckedChange(!checked)
      }}
      className={cn(
        // On a touch screen it takes 44 px of height: the box drawn stays 24 px.
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-input transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-50 aria-checked:bg-primary pointer-coarse:after:absolute pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:inset-x-0',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-block size-4 rounded-full bg-background shadow transition-transform',
          checked ? 'translate-x-6' : 'translate-x-1 bg-muted-foreground',
        )}
      />
    </button>
  )
}
