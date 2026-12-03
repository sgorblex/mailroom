import { useEffect, useRef, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react"

import { cn } from "@/lib/utils"

// Each within the window less a 1rem gutter a side: a class's max-width takes the place of the
// browser's own, which kept one.
const SIZES = {
  md: "max-w-[min(28rem,calc(100vw-2rem))]",
  lg: "w-full max-w-[min(36rem,calc(100vw-2rem))]",
}

/**
 * A modal over the page: the browser's `<dialog>`, which traps focus, closes on Escape and hides
 * the rest from screen readers. Mounted while open; Escape calls `onCancel`, its own only, not that
 * of a dialog opened from within it (React passes `cancel` up its tree). `lg` is for content that
 * takes the dialog's width rather than setting its own; `className` places one elsewhere (a drawer),
 * and `onClick` sees the clicks on it, its backdrop's included (their target is the dialog itself).
 * `style` is for what a class cannot know (the on-screen keyboard's height, in `Sheet`). However
 * it closes, focus goes back to what had it when it opened (a menu's anchor, for a dialog one of
 * its items opened), unless something else took it meanwhile.
 */
export function Dialog({
  label,
  onCancel,
  size = "md",
  className,
  style,
  onClick,
  children,
}: {
  label: string
  onCancel: () => void
  size?: keyof typeof SIZES
  className?: string
  style?: CSSProperties
  onClick?: (event: MouseEvent<HTMLDialogElement>) => void
  children: ReactNode
}): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      // The browser gives focus back only to a dialog closed in place, not one taken off the page.
      const now = document.activeElement
      if (opener instanceof HTMLElement && opener.isConnected && (now === null || now === document.body)) {
        opener.focus()
      }
    }
  }, [])

  return (
    // `onClick` is the caller's: a click on the backdrop, or on a link (which Enter clicks too).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialog}
      aria-label={label}
      data-size={size}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) {
          return
        }
        event.preventDefault()
        onCancel()
      }}
      onClick={onClick}
      style={style}
      className={cn("m-auto rounded-lg border bg-background p-4 text-foreground backdrop:bg-black/50", SIZES[size], className)}
    >
      {children}
    </dialog>
  )
}
