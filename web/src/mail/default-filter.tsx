import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode, type RefObject, type SubmitEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ListFilter, X } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import {
  clearFolderFilter,
  clearViewFilter,
  setFolderFilter,
  setViewFilter,
  type SearchQuery,
} from '@/api/mail.ts'
import type { SheetClose } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { MAIL_NS } from './i18n.ts'
import { mailErrorMessage } from './messages.ts'
import { DEFAULT_FILTERS_KEY, defaultFiltersQuery, viewsQuery } from './queries.ts'
import { filterLabel, filterOf, filterProblem, filterTarget, type FilterTarget } from './default-filters.ts'
import { savableLine } from './views.ts'
import { useRefresh } from './refresh-context.ts'
import { useTriage } from './triage-context.ts'

/** How long a count of hidden messages is shown before it is read again, the list opened anew. */
const HIDDEN_STALE_MS = 60_000

/**
 * The control a click on the chip's ✕ or on *Apply the default filter* hands focus to: the other
 * one, which takes its place once the list is read anew. Whichever of them mounts next clears it.
 */
let focusOnMount: 'remove' | 'apply' | null = null

/** Focuses the button `ref` holds as it mounts, when it is the one handed focus (`focusOnMount`). */
function useHandedFocus(own: 'remove' | 'apply'): RefObject<HTMLButtonElement | null> {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusOnMount === own) {
      ref.current?.focus()
    }
    focusOnMount = null
  }, [own])
  return ref
}

/**
 * Above a list narrowed by its default filter: what it keeps ("Filter: Not handled") and, once
 * counted, how many it leaves out, as the list is read without its quick filters. The count is
 * read with the list, again once a minute old, at each Refresh and after a bulk action, never
 * at each live update; removing the chip shows the whole list for this visit only.
 */
export function DefaultFilterChip({
  line,
  source,
  count,
}: {
  line: string
  /** The list's source: its count is read again with its first page. */
  source: string
  /** Counts what the filter hides; `null` when it is not counted (a search). */
  count: ((signal: AbortSignal) => Promise<number>) | null
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const { refreshes } = useRefresh()
  const { bulkActions } = useTriage()
  const hidden = useQuery({
    queryKey: hiddenKey(source, refreshes + bulkActions),
    queryFn: ({ signal }) => (count === null ? Promise.resolve(0) : count(signal)),
    enabled: count !== null,
    staleTime: HIDDEN_STALE_MS,
    // The count before a refresh stays on show while it is read again: the same list's only.
    placeholderData: (previous, before) => (count !== null && before?.queryKey[1] === source ? previous : undefined),
  }).data
  const label = t('defaultFilter.chip', { filter: filterLabel(t, line) })
  const remove = useHandedFocus('remove')
  return (
    <div className="flex max-w-full items-center gap-1 self-start rounded-md border py-0.5 pr-0.5 pl-2 text-xs">
      <ListFilter aria-hidden="true" className="size-3.5 shrink-0" />
      {/* Only the text is announced as it changes (the count read), not the button beside it. */}
      <span role="status" className="min-w-0 truncate" title={line}>
        {label}
        {hidden !== undefined && hidden > 0 && ` · ${t('defaultFilter.hidden', { count: hidden })}`}
      </span>
      <Button
        ref={remove}
        type="button"
        variant="ghost"
        size="icon"
        // A finger's 44px target on a touch screen, the chip no taller.
        className="relative size-6 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
        aria-label={t('defaultFilter.remove')}
        title={t('defaultFilter.remove')}
        onClick={() => {
          focusOnMount = 'apply'
          void navigate({ to: '/mail', search: (previous) => ({ ...previous, unfiltered: true }) })
        }}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

/** A list's count of hidden messages, at the list's `generation` (its refreshes and bulk actions): apart from its pages, which live updates read again. */
function hiddenKey(source: string, generation: number): readonly unknown[] {
  return ['mail-default-filter-hidden', source, generation]
}

/** In place of the chip when the default filters could not be read: the list is shown whole meanwhile. */
export function DefaultFilterFailed({ onRetry }: { onRetry: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <div className="flex flex-wrap items-center gap-2 self-start text-xs text-muted-foreground">
      <span role="status">{t('defaultFilter.failedToLoad')}</span>
      <Button type="button" variant="outline" size="xs" onClick={onRetry}>
        {t('auth.retry')}
      </Button>
    </div>
  )
}

/** In place of the chip once removed: puts the default filter back. */
export function DefaultFilterOff(): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  const apply = useHandedFocus('apply')
  return (
    <Button
      ref={apply}
      type="button"
      variant="ghost"
      size="xs"
      className="self-start"
      onClick={() => {
        focusOnMount = 'remove'
        void navigate({ to: '/mail', search: (previous) => ({ ...previous, unfiltered: undefined }) })
      }}
    >
      <ListFilter aria-hidden="true" />
      {t('defaultFilter.apply')}
    </Button>
  )
}

function failureText(t: TFunction, error: unknown): string {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'invalid_argument':
        return t('defaultFilter.errors.refused')
      case 'too_many_default_filters':
        return t('defaultFilter.errors.tooMany')
      case 'view_not_found':
        return t('views.notFound')
    }
  }
  return mailErrorMessage(t, error, t('defaultFilter.errors.failed'))
}

/**
 * The default filter of a folder or a saved view (`target`, named `name`): its line, checked as
 * typed, saved, or cleared. `initial` fills the box in place of the one kept (`current`).
 */
export function DefaultFilterDialog({
  target,
  name,
  current,
  initial,
  onCancel,
  onDone,
}: {
  target: FilterTarget
  name: string
  current: string | null
  initial?: string
  onCancel: () => void
  onDone: (kept: string | null) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const id = useId()
  const [line, setLine] = useState(initial ?? current ?? '')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const problem = filterProblem(t, line)
  const title = t('defaultFilter.title', { name })

  async function act(kept: string | null, close: SheetClose): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      if (kept === null) {
        await ('view' in target ? clearViewFilter(target.view) : clearFolderFilter(target.account, target.folder))
      } else {
        await ('view' in target ? setViewFilter(target.view, kept) : setFolderFilter(target.account, target.folder, kept))
      }
      await queryClient.invalidateQueries({ queryKey: DEFAULT_FILTERS_KEY })
      close(() => {
        onDone(kept)
      })
    } catch (error) {
      setFailure(failureText(t, error))
      setBusy(false)
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>, close: SheetClose): void {
    event.preventDefault()
    // Not the search form's, which a dialog opened from it is portalled out of.
    event.stopPropagation()
    setTouched(true)
    if (problem !== null) {
      document.getElementById(id)?.focus()
      return
    }
    if (!busy) {
      void act(line.trim(), close)
    }
  }

  const shownProblem = touched ? problem : null
  return (
    <ResponsiveDialog label={title} busy={busy} onCancel={onCancel}>
      {(close) => (
        <form noValidate onSubmit={(event) => { submit(event, close) }} className="flex w-96 max-w-full flex-col gap-3">
          <h2 className="text-base font-medium">{title}</h2>
          <p className="text-sm text-muted-foreground">{unbrokenTerms(t('defaultFilter.note'))}</p>
          <div className="flex flex-col gap-1">
            <label htmlFor={id} className="text-sm font-medium">
              {t('defaultFilter.line')}
            </label>
            <Input
              id={id}
              value={line}
              placeholder="-is:handled"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={shownProblem !== null || undefined}
              aria-describedby={shownProblem === null ? undefined : `${id}-error`}
              onChange={(event) => {
                setLine(event.target.value)
              }}
            />
            {shownProblem !== null && (
              <p id={`${id}-error`} className="text-sm text-destructive">
                {shownProblem}
              </p>
            )}
          </div>
          {failure !== null && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            {current !== null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mr-auto"
                disabled={busy}
                onClick={() => {
                  void act(null, close)
                }}
              >
                {t('defaultFilter.clear')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                close()
              }}
            >
              {t('defaultFilter.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {t('defaultFilter.save')}
            </Button>
          </div>
        </form>
      )}
    </ResponsiveDialog>
  )
}

/**
 * "Use as default filter" for the search shown, when it is in a folder or a saved view: its terms
 * (without where it searches) open that folder's or view's default filter, to save. A search the
 * index cannot answer (words, Gmail's syntax) cannot be one.
 */
export function UseAsDefaultFilter({ accountId, folder, query }: { accountId: AccountId; folder: string; query: SearchQuery }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const filters = useQuery(defaultFiltersQuery())
  const views = useQuery(viewsQuery())
  const [open, setOpen] = useState(false)
  const target = filterTarget(accountId, folder, query, undefined)
  const line = savableLine({ ...query, account: undefined, folder: undefined, view: undefined })
  if (target === null || line === null || filters.isPending) {
    return null
  }
  const name = 'view' in target ? (views.data?.find((each) => each.id === target.view)?.name ?? '') : target.folder
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => {
          setOpen(true)
        }}
      >
        <ListFilter aria-hidden="true" />
        {t('defaultFilter.useSearch')}
      </Button>
      {/* Out of the search form: a form holds no other form. */}
      {open &&
        createPortal(
          <DefaultFilterDialog
            target={target}
            name={name}
            current={filterOf(filters.data, target)?.query ?? null}
            initial={line}
            onCancel={() => {
              setOpen(false)
            }}
            onDone={() => {
              setOpen(false)
            }}
          />,
          document.body,
        )}
    </>
  )
}

/** A search term in prose (`-is:handled`, `from:…`, `in:`): kept on one line, never broken after its minus. */
const TERM = /(-?[a-z]+:[^\s,.)]*)/

/** `text` with each search term in it unbroken (`TERM`). */
function unbrokenTerms(text: string): ReactNode[] {
  return text.split(TERM).map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  )
}
