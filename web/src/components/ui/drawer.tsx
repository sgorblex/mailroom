import type { MouseEvent, ReactElement, ReactNode } from 'react'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'

/**
 * A menu sliding in from the left over the whole height, under a row with its title and its Close
 * button: a modal dialog, which keeps focus within it and the page behind out of reach. Escape,
 * the scrim, Close or a link followed calls `onClose`; `Dialog` then gives the focus back.
 */
export function Drawer({
  label,
  title,
  closeLabel,
  onClose,
  children,
}: {
  label: string
  title: string
  closeLabel: string
  onClose: () => void
  children: ReactNode
}): ReactElement {
  function onClick(event: MouseEvent<HTMLDialogElement>): void {
    const drawer = event.currentTarget
    // The scrim is the dialog itself, which its content fills.
    if (event.target === drawer) {
      onClose()
      return
    }
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    // A link of the drawer, not one in a dialog opened from it.
    if (link !== null && link.closest('dialog') === drawer) {
      onClose()
    }
  }

  return (
    <Dialog
      label={label}
      onCancel={onClose}
      onClick={onClick}
      className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-80 max-w-[85vw] rounded-none border-0 border-r p-0 shadow-lg transition-[translate] duration-200 starting:open:-translate-x-full motion-reduce:transition-none"
    >
      <div className="flex h-full flex-col overflow-y-auto pt-[env(safe-area-inset-top)]">
        <div className="flex items-center gap-1 px-3 pt-2">
          <p className="min-w-0 flex-1 px-2 text-base font-semibold">{title}</p>
          <Button type="button" variant="ghost" size="icon" aria-label={closeLabel} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
        {children}
      </div>
    </Dialog>
  )
}
