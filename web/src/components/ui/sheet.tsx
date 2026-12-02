import type { ReactElement, ReactNode } from 'react'
import { X } from 'lucide-react'

import { useBackCloses, type SheetClose } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { useKeyboardInset } from '@/lib/keyboard-inset.ts'

/**
 * A modal sheet at the foot of the window, the phone's menus and pickers: a `Dialog` (focus kept
 * in it, Escape and a tap on the scrim close it) that slides up unless less motion is asked for,
 * with a grab handle, `title` over its content, the content scrolling inside it, clear of the home
 * indicator and kept above the on-screen keyboard. Back closes it too (`useBackCloses`). Mounted
 * while open; `onClose` unmounts it. `children` may take the sheet's `close`, which runs what
 * follows a choice once the sheet and its history entry are gone. While `busy` (a form saving),
 * Escape and the scrim leave it open; Back, which cannot be refused, still closes it, and what the
 * save would have run after it then does not (`close` closes once). `full`, given the close
 * button's name, takes the whole screen instead, for a long list searched from its top (a folder
 * picker): its title over it, beside that button.
 */
export function Sheet({
  label,
  title,
  busy = false,
  full,
  onClose,
  children,
}: {
  label: string
  title?: string
  busy?: boolean
  /** The whole screen, the close button named so. */
  full?: { closeLabel: string }
  onClose: () => void
  children: ReactNode | ((close: SheetClose) => ReactNode)
}): ReactElement {
  const close = useBackCloses(onClose)
  const keyboard = useKeyboardInset()
  if (full !== undefined) {
    return (
      <Dialog
        label={label}
        onCancel={() => {
          if (!busy) {
            close()
          }
        }}
        style={{ height: `calc(100dvh - ${String(keyboard)}px)` }}
        className="m-0 max-h-none w-full max-w-none rounded-none border-0 p-0"
      >
        <div
          data-sheet=""
          className="flex h-full flex-col pt-[env(safe-area-inset-top)] pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
        >
          <div className="flex shrink-0 items-center gap-2 border-b py-1 pr-1 pl-4">
            <p aria-hidden="true" className="min-w-0 flex-1 truncate text-sm font-medium">
              {title ?? label}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 pointer-coarse:size-11"
              aria-label={full.closeLabel}
              onClick={() => {
                if (!busy) {
                  close()
                }
              }}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col px-2 pt-2">{typeof children === 'function' ? children(close) : children}</div>
        </div>
      </Dialog>
    )
  }
  return (
    <Dialog
      label={label}
      onCancel={() => {
        if (!busy) {
          close()
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          close()
        }
      }}
      style={{ marginBottom: keyboard }}
      className="mx-auto mt-auto mb-0 max-h-none w-full max-w-lg overflow-hidden rounded-t-2xl rounded-b-none border-b-0 p-0 shadow-lg transition-[translate] duration-200 starting:open:translate-y-full motion-reduce:transition-none"
    >
      <div
        data-sheet=""
        style={{ maxHeight: `calc(85dvh - ${String(keyboard)}px)` }}
        className="flex flex-col pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
      >
        <div aria-hidden="true" className="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/40" />
        {title !== undefined && (
          <p aria-hidden="true" className="truncate border-b px-5 pt-1 pb-2 text-sm font-medium text-muted-foreground">
            {title}
          </p>
        )}
        <div className="min-h-0 overflow-y-auto overscroll-contain px-2 pt-1">{typeof children === 'function' ? children(close) : children}</div>
      </div>
    </Dialog>
  )
}
