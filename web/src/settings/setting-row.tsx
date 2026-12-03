import { useId, useState, type ReactElement, type ReactNode, type Ref } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'
import { cn } from '@/lib/utils.ts'

/** A settings `<select>`'s look. */
export const SELECT = 'h-9 min-w-0 rounded-md border bg-background px-2 text-sm text-foreground pointer-coarse:h-11'

/** A category's sections in one panel, each row divided from the next. */
export const PANEL = 'overflow-hidden rounded-xl border bg-card'

/** Rows held together (a section of several): divided from each other. */
export function SettingRows({ children }: { children: ReactNode }): ReactElement {
  return <div className="flex flex-col divide-y">{children}</div>
}

/** A note of a section's own beside its rows (its intro, what a save did): padded as a row. */
export function RowNote({ children, className }: { children: ReactNode; className?: string }): ReactElement {
  return <div className={cn('px-4 py-3 text-sm md:px-5', className)}>{children}</div>
}

export interface SettingRowProps {
  /** The id of its title, which names it. */
  titleId: string
  title: ReactNode
  /** What it does, its state or its `Default: …` line: under the title. */
  description?: ReactNode
  /** Its control: right of the text, below it on a phone. */
  control?: ReactNode
  /** What shows below the row: a message, a list, an editor. */
  children?: ReactNode
  /** Its title's level: 3 for a section of its own, 4 for one of a section's rows. */
  level?: 3 | 4
  /** Its title, for focus to go back to (once what held it is gone). */
  titleRef?: Ref<HTMLHeadingElement>
}

/**
 * One setting as a row, as the settings' mockup draws it: its name and description at the left,
 * its control at the right (wrapping below the text on a phone), what it shows besides underneath.
 * A region named by its title.
 */
export function SettingRow({ titleId, title, description, control, children, level = 3, titleRef }: SettingRowProps): ReactElement {
  const Title = level === 3 ? 'h3' : 'h4'
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3 px-4 py-3.5 md:px-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
        <div className="flex min-w-0 flex-col gap-0.5 md:flex-1">
          <Title id={titleId} ref={titleRef} tabIndex={titleRef === undefined ? undefined : -1} className="text-sm font-medium outline-none">
            {title}
          </Title>
          {description !== undefined && <div className="flex flex-col gap-0.5 text-sm text-muted-foreground">{description}</div>}
        </div>
        {control !== undefined && control !== null && control !== false && (
          <div data-slot="setting-control" className="flex min-w-0 flex-wrap items-center gap-2 md:max-w-[60%] md:shrink-0 md:justify-end">
            {control}
          </div>
        )}
      </div>
      {children}
    </section>
  )
}

/** A button of a row's control: 44 px tall on a touch screen. */
export const ROW_BUTTON = 'pointer-coarse:h-11 pointer-coarse:px-4'

/** What a row's save did, under it: its failure (an alert), or that it was saved. */
export function SaveOutcome({
  outcome,
  saved,
}: {
  outcome: { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }
  saved: string
}): ReactElement | null {
  if (outcome.kind === 'failed') {
    return (
      <p role="alert" className="text-sm text-destructive">
        {outcome.message}
      </p>
    )
  }
  return outcome.kind === 'saved' ? (
    <p role="status" className="text-sm">
      {saved}
    </p>
  ) : null
}

/**
 * A row whose editor opens below it from a button of its control (`open`, "Edit" or what it
 * holds: "18 folders"), with `aria-expanded`. The editor gets `close`, for its Save and Cancel:
 * it goes, and focus goes back to the button. Folded again by the button, an editor stays on the
 * page, hidden: what was typed in it survives, and leaving the page with it unsaved still asks.
 * With `dialog` it opens over the page instead (the whole screen on a phone), for a long list
 * (folders) that would make the page tall; `close` closes it.
 */
export function EditorRow({
  open: openLabel,
  openName,
  before,
  initiallyOpen = false,
  dialog,
  children,
  ...row
}: Omit<SettingRowProps, 'control' | 'children'> & {
  /** Opens over the page: its name, and its close button's. */
  dialog?: { label: string; closeLabel: string }
  /** The button's text. */
  open: ReactNode
  /** The button's accessible name, where its text alone says too little ("Edit"). */
  openName?: string
  /** More of the control, before the button (Test). */
  before?: ReactNode
  initiallyOpen?: boolean
  children: (close: () => void) => ReactNode
}): ReactElement {
  const [open, setOpen] = useState(initiallyOpen)
  const [kept, setKept] = useState(initiallyOpen)
  const buttonId = useId()
  const editorId = useId()

  function close(): void {
    setOpen(false)
    setKept(false)
    // The editor that held focus is gone.
    requestAnimationFrame(() => document.getElementById(buttonId)?.focus())
  }

  return (
    <SettingRow
      {...row}
      control={
        <>
          {before}
          <Button
            id={buttonId}
            type="button"
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            aria-label={openName}
            aria-expanded={open}
            aria-controls={dialog === undefined ? editorId : undefined}
            aria-haspopup={dialog === undefined ? undefined : 'dialog'}
            onClick={() => {
              setOpen(!open)
              setKept(true)
            }}
          >
            {openLabel}
          </Button>
        </>
      }
    >
      {dialog === undefined ? (
        // Always there, so `aria-controls` names an element; empty until first opened.
        <div id={editorId} hidden={!open} className="min-w-0">
          {kept && children(close)}
        </div>
      ) : (
        open && (
          <ResponsiveDialog
            label={dialog.label}
            full={{ closeLabel: dialog.closeLabel }}
            onCancel={() => {
              setOpen(false)
              setKept(false)
            }}
          >
            {(done) => (
              <div className="flex min-w-0 flex-col gap-3">
                <h2 className="text-base font-medium max-md:sr-only">{dialog.label}</h2>
                {children(() => {
                  done()
                })}
                {/* A phone's sheet has its close button at its top. */}
                <div className="flex justify-end max-md:hidden">
                  <Button
                    type="button"
                    onClick={() => {
                      done()
                    }}
                  >
                    {dialog.closeLabel}
                  </Button>
                </div>
              </div>
            )}
          </ResponsiveDialog>
        )
      )}
    </SettingRow>
  )
}
