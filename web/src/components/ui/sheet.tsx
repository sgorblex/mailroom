import { useEffect, useState, type ReactElement, type ReactNode } from 'react'

import { useBackCloses, type SheetClose } from '@/components/ui/back-closes.ts'
import { Dialog } from '@/components/ui/dialog.tsx'

/** How far the on-screen keyboard reaches over the bottom of the window, where it does not resize it. */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const viewport = window.visualViewport
    if (viewport == null) {
      return
    }
    const update = (): void => {
      setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)))
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
  return inset
}

/**
 * A modal sheet at the foot of the window, the phone's menus and pickers: a `Dialog` (focus kept
 * in it, Escape and a tap on the scrim close it) that slides up unless less motion is asked for,
 * with a grab handle, `title` over its content, the content scrolling inside it, clear of the home
 * indicator and kept above the on-screen keyboard. Back closes it too (`useBackCloses`). Mounted
 * while open; `onClose` unmounts it. `children` may take the sheet's `close`, which runs what
 * follows a choice once the sheet and its history entry are gone.
 */
export function Sheet({
  label,
  title,
  onClose,
  children,
}: {
  label: string
  title?: string
  onClose: () => void
  children: ReactNode | ((close: SheetClose) => ReactNode)
}): ReactElement {
  const close = useBackCloses(onClose)
  const keyboard = useKeyboardInset()
  return (
    <Dialog
      label={label}
      onCancel={() => {
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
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
