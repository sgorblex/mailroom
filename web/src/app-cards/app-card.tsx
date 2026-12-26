import { useId, type ReactElement, type ReactNode } from 'react'

import { heightVariable } from '@/lib/height-variable.ts'

// Measured, as the deploy banner is: the toasts show above it.
const measure = heightVariable('--app-card')

/**
 * A suggestion at the foot of the window, over the page and under menus, toasts and dialogs; it
 * never takes focus. Its height is `--app-card`. It hides while a message or a draft is open
 * (`data-mail-open`), whose foot and action bar it would cover.
 */
export function AppCard({
  icon,
  title,
  body,
  children,
  buttons,
}: {
  icon: ReactNode
  title: string
  body: string
  children?: ReactNode
  buttons: ReactNode
}): ReactElement {
  const titleId = useId()
  return (
    <div
      ref={measure}
      className="pointer-events-none fixed inset-x-0 bottom-[env(safe-area-inset-bottom)] z-40 flex justify-center px-3 pb-3 group-has-[[data-mail-open]]/shell:hidden lg:justify-end"
    >
      <section
        aria-labelledby={titleId}
        className="pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-xl border bg-card p-4 text-sm text-card-foreground shadow-xl"
      >
        <div className="flex items-start gap-3">
          {icon}
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id={titleId} className="font-semibold">
              {title}
            </h2>
            <p className="text-muted-foreground">{body}</p>
          </div>
        </div>
        {children}
        <div className="flex justify-end gap-2">{buttons}</div>
      </section>
    </div>
  )
}
