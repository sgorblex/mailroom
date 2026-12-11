import type { ReactElement, Ref } from 'react'

import { Button } from '@/components/ui/button.tsx'

/**
 * Cancel, then the action: opening the dialog focuses Cancel where no field comes first. While
 * `busy` (a save under way), Cancel waits for it.
 */
export function Buttons({
  cancel,
  confirm,
  disabled,
  busy = false,
  destructive = false,
  onCancel,
  cancelRef,
}: {
  cancel: string
  confirm: string | null
  disabled: boolean
  busy?: boolean
  destructive?: boolean
  onCancel: () => void
  cancelRef?: Ref<HTMLButtonElement>
}): ReactElement {
  return (
    <div className="mt-4 flex justify-end gap-2">
      <Button ref={cancelRef} type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
        {cancel}
      </Button>
      {confirm !== null && (
        <Button type="submit" variant={destructive ? 'destructive' : 'default'} size="sm" disabled={disabled}>
          {confirm}
        </Button>
      )}
    </div>
  )
}
