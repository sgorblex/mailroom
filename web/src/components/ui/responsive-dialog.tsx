import type { ReactElement, ReactNode } from 'react'

import { useBackCloses, type SheetClose } from '@/components/ui/back-closes.ts'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Sheet } from '@/components/ui/sheet.tsx'
import { usePhoneAtOpen } from '@/lib/media-query.ts'

/**
 * A picker's or a short form's dialog: a `Sheet` on a phone (below `md`, as the window was when it
 * opened), where Back closes it too, and the centred `Dialog` elsewhere. A confirmation stays a
 * `Dialog` everywhere. `children` may take `close`, which calls `onCancel`, then `then` (on a
 * phone, once the sheet's history entry is gone): what a choice does goes there, so that a page it
 * opens comes after that entry rather than on top of it. `close` closes once, however often it is
 * asked: a form's Cancel goes through it, so that a save landing after it does nothing more. While
 * `busy` (a form saving), Escape and a sheet's scrim leave it open. `full`, for a long list searched
 * from its top, takes the whole screen on a phone (`Sheet`'s `full`) and is a wide dialog no taller
 * than the window elsewhere, its content scrolling.
 */
export function ResponsiveDialog({
  label,
  size,
  busy = false,
  full,
  onCancel,
  children,
}: {
  label: string
  size?: 'md' | 'lg'
  busy?: boolean
  /** The whole screen on a phone, the close button named so. */
  full?: { closeLabel: string }
  onCancel: () => void
  children: ReactNode | ((close: SheetClose) => ReactNode)
}): ReactElement {
  const phone = usePhoneAtOpen()
  // The desktop's close: no history entry, but once only, as the sheet's.
  const plain = useBackCloses(onCancel, false)
  const content = (close: SheetClose): ReactNode => (typeof children === 'function' ? children(close) : children)
  if (phone && full !== undefined) {
    return (
      <Sheet label={label} busy={busy} full={full} onClose={onCancel}>
        {(close) => <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">{content(close)}</div>}
      </Sheet>
    )
  }
  if (phone) {
    return (
      <Sheet label={label} busy={busy} onClose={onCancel}>
        {/* The content takes the sheet's width, whatever width it sets itself in a dialog. */}
        {(close) => <div className="px-3 pt-1 pb-2 *:w-full">{content(close)}</div>}
      </Sheet>
    )
  }
  return (
    <Dialog
      label={label}
      size={full === undefined ? size : 'lg'}
      className={full === undefined ? undefined : 'max-h-[85dvh] overflow-y-auto'}
      onCancel={() => {
        if (!busy) {
          plain()
        }
      }}
    >
      {content(plain)}
    </Dialog>
  )
}
