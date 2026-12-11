import { useContext, useId, useRef, useState, type ReactElement, type ReactNode, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'

import { AccountsContext, useAccountName } from '@/accounts/accounts-context.ts'
import { ApiRequestError } from '@/api/http.ts'
import { BUILT_IN_VIEWS } from '@/api/mail.ts'
import {
  changeQuickView,
  createQuickView,
  deleteQuickView,
  MAX_QUICK_VIEW_NAME,
  MAX_QUICK_VIEW_PLACES,
  ROW_PARTS,
  setDefaultQuickView,
  type Place,
  type QuickView,
  type RowPart,
} from '@/api/quick-views.ts'
import type { SheetClose } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { Buttons } from './dialog-buttons.tsx'
import { FolderSourcesField } from './folder-sources.tsx'
import { MAIL_NS } from './i18n.ts'
import { mailErrorMessage } from './messages.ts'
import { defaultOf, filterProblem, isSamePlace, placeName, quickViewError } from './quick-views.ts'
import { QUICK_VIEWS_KEY, quickViewsQuery, viewsQuery } from './queries.ts'
import { builtInViewName } from './views.ts'

/** A field of the form, under its label, with what is wrong with it once the user tried to save. */
function LineField({
  id,
  label,
  value,
  problem,
  note,
  placeholder,
  maxLength,
  onChange,
}: {
  id: string
  label: string
  value: string
  problem: string | null
  note?: ReactNode
  placeholder?: string
  maxLength?: number
  onChange: (value: string) => void
}): ReactElement {
  const described = [problem === null ? null : `${id}-error`, note === undefined ? null : `${id}-note`].filter((each) => each !== null)
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={problem !== null || undefined}
        aria-describedby={described.length === 0 ? undefined : described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
      {problem !== null && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {note !== undefined && (
        <p id={`${id}-note`} className="text-sm text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  )
}

/** One choice of a few, each a radio button. */
function Choices<T extends string>({
  legend,
  value,
  choices,
  onChange,
}: {
  legend: string
  value: T
  choices: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}): ReactElement {
  const name = useId()
  return (
    <fieldset className="flex min-w-0 flex-col">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {choices.map((choice) => (
        <label key={choice.value} className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
          <input
            type="radio"
            name={name}
            className="size-4 shrink-0 accent-primary"
            checked={choice.value === value}
            onChange={() => {
              onChange(choice.value)
            }}
          />
          <span className="min-w-0 truncate">{choice.label}</span>
        </label>
      ))}
    </fieldset>
  )
}

/**
 * A quick view made (`quickView` null) or edited: its name, its filter, checked as typed as the
 * server would, its order, what its rows show and the lists it is offered above, and whether the list it was opened
 * from (`place`, if it is one list) opens with it. `line` fills a new one's filter; `asDefault`, a new one
 * starts as that list's default.
 */
export function QuickViewDialog({
  quickView,
  place,
  line: initial = '',
  asDefault = false,
  onCancel,
  onDone,
}: {
  quickView: QuickView | null
  place: Place | null
  line?: string
  asDefault?: boolean
  onCancel: () => void
  onDone: (kept: QuickView) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const accounts = useContext(AccountsContext) ?? []
  const accountName = useAccountName()
  const saved = useQuery(viewsQuery()).data
  const id = useId()
  const [name, setName] = useState(quickView?.name ?? '')
  const [line, setLine] = useState(quickView?.query ?? initial)
  const [order, setOrder] = useState<QuickView['order']>(quickView?.order ?? 'newest')
  const [hidden, setHidden] = useState<readonly RowPart[]>(quickView?.hidden ?? [])
  const [everywhere, setEverywhere] = useState(quickView?.places == null)
  const [chosen, setChosen] = useState<Place[]>(quickView?.places ?? (place === null ? [] : [place]))
  const wasDefault = quickView !== null && place !== null && quickView.default_in.some((each) => isSamePlace(each, place))
  const [isDefault, setIsDefault] = useState(quickView === null ? asDefault : wasDefault)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const nameProblem = name.trim() === '' ? t('quickViews.errors.nameMissing') : null
  const lineProblem = filterProblem(t, line)
  const placesProblem = everywhere
    ? null
    : chosen.length === 0
      ? t('quickViews.errors.noPlace')
      : chosen.length > MAX_QUICK_VIEW_PLACES
        ? t('quickViews.errors.tooManyPlaces', { count: MAX_QUICK_VIEW_PLACES })
        : null
  // The list it was opened from, out of those chosen, cannot open with it.
  const offeredHere = place !== null && (everywhere || chosen.some((each) => isSamePlace(each, place)))
  const opensHere = isDefault && offeredHere
  const title = quickView === null ? t('quickViews.new') : t('quickViews.editTitle', { name: quickView.name })
  const views = [...BUILT_IN_VIEWS.map((key) => ({ key, label: builtInViewName(t, key) })), ...(saved ?? []).map((each) => ({ key: each.id, label: each.name }))]

  async function save(close: SheetClose): Promise<void> {
    setBusy(true)
    setFailure(null)
    const fields = {
      name: name.trim(),
      query: line.trim() === '' ? null : line.trim(),
      order,
      hidden: ROW_PARTS.filter((part) => hidden.includes(part)),
      places: everywhere ? null : chosen,
      defaultHere: place === null || opensHere === wasDefault ? undefined : { place, on: opensHere },
    }
    try {
      const kept = await (quickView === null ? createQuickView(fields) : changeQuickView(quickView.id, fields))
      await queryClient.invalidateQueries({ queryKey: QUICK_VIEWS_KEY })
      close(() => {
        onDone(kept)
      })
    } catch (error) {
      setFailure(quickViewError(t, error))
      setBusy(false)
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>, close: SheetClose): void {
    event.preventDefault()
    // Not the search form's, which a dialog opened from it is portalled out of.
    event.stopPropagation()
    setTouched(true)
    const invalid = nameProblem !== null ? `${id}-name` : lineProblem !== null ? `${id}-line` : null
    if (invalid !== null) {
      document.getElementById(invalid)?.focus()
      return
    }
    if (placesProblem === null && !busy) {
      void save(close)
    }
  }

  return (
    <ResponsiveDialog label={title} size="lg" busy={busy} onCancel={onCancel}>
      {(close) => (
        <form noValidate onSubmit={(event) => { submit(event, close) }} className="flex flex-col gap-3">
          <h2 className="text-base font-medium">{title}</h2>
          <LineField
            id={`${id}-name`}
            label={t('quickViews.name')}
            value={name}
            problem={touched ? nameProblem : null}
            maxLength={MAX_QUICK_VIEW_NAME}
            onChange={setName}
          />
          <LineField
            id={`${id}-line`}
            label={t('quickViews.filter')}
            value={line}
            problem={touched ? lineProblem : null}
            note={unbrokenTerms(t('quickViews.filterNote'))}
            placeholder="from:ada@example.org"
            onChange={setLine}
          />
          <Choices
            legend={t('quickViews.sort')}
            value={order}
            choices={[
              { value: 'newest', label: t('quickViews.newest') },
              { value: 'oldest', label: t('quickViews.oldest') },
            ]}
            onChange={setOrder}
          />
          <fieldset className="flex min-w-0 flex-col" aria-describedby={`${id}-rows-note`}>
            <legend className="mb-1 text-sm font-medium">{t('quickViews.rows')}</legend>
            <div className="grid grid-cols-2 gap-x-4">
              {ROW_PARTS.map((part) => (
                <label key={part} className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={!hidden.includes(part)}
                    onChange={(event) => {
                      const on = event.target.checked
                      setHidden((before) => (on ? before.filter((each) => each !== part) : [...before, part]))
                    }}
                  />
                  <span className="min-w-0">{t(`quickViews.parts.${part}`)}</span>
                </label>
              ))}
            </div>
            <p id={`${id}-rows-note`} className="text-sm text-muted-foreground">
              {t('quickViews.rowsNote')}
            </p>
          </fieldset>
          <Choices
            legend={t('quickViews.offered')}
            value={everywhere ? 'everywhere' : 'chosen'}
            choices={[
              { value: 'everywhere', label: t('quickViews.everywhere') },
              { value: 'chosen', label: t('quickViews.onlyIn') },
            ]}
            onChange={(value) => {
              setEverywhere(value === 'everywhere')
            }}
          />
          {!everywhere && (
            <>
              <fieldset className="flex min-w-0 flex-col">
                <legend className="mb-1 text-sm font-medium">{t('views.title')}</legend>
                <div className="max-h-[25dvh] overflow-y-auto rounded-md border p-2 in-data-sheet:max-h-none">
                  {views.map(({ key, label }) => (
                    <label key={key} className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={chosen.some((each) => isSamePlace(each, { view: key }))}
                        onChange={(event) => {
                          const on = event.target.checked
                          setChosen((before) => (on ? [...before, { view: key }] : before.filter((each) => !isSamePlace(each, { view: key }))))
                        }}
                      />
                      <span className="min-w-0 truncate">{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <FolderSourcesField
                accounts={accounts}
                legend={t('views.folders')}
                chosen={chosen.flatMap((each) => ('view' in each ? [] : [{ account_id: each.account, folder: each.folder }]))}
                noneNote=""
                fullNote={t('quickViews.errors.tooManyPlaces', { count: MAX_QUICK_VIEW_PLACES })}
                onChange={(sources) => {
                  setChosen((before) => [
                    ...before.filter((each) => 'view' in each),
                    ...sources.map((source) => ({ account: source.account_id, folder: source.folder })),
                  ])
                }}
              />
              {touched && placesProblem !== null && (
                <p role="alert" className="text-sm text-destructive">
                  {placesProblem}
                </p>
              )}
            </>
          )}
          {place !== null && (
            <label className="flex min-w-0 items-center gap-2 py-1 text-sm pointer-coarse:py-2">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                checked={opensHere}
                disabled={!offeredHere}
                onChange={(event) => {
                  setIsDefault(event.target.checked)
                }}
              />
              <span className="min-w-0">{t('quickViews.opensWith', { place: placeName(t, place, saved, accountName) })}</span>
            </label>
          )}
          {failure !== null && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <Buttons
            cancel={t('quickViews.cancel')}
            confirm={t('quickViews.save')}
            disabled={busy}
            busy={busy}
            onCancel={() => {
              close()
            }}
          />
        </form>
      )}
    </ResponsiveDialog>
  )
}

/** Asks before a quick view goes, naming the lists that open with it: they open whole from then on. */
export function DeleteQuickViewDialog({
  quickView,
  onCancel,
  onDone,
}: {
  quickView: QuickView
  onCancel: () => void
  onDone: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const accountName = useAccountName()
  const saved = useQuery(viewsQuery()).data
  const cancel = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const title = t('quickViews.deleteTitle', { name: quickView.name })
  const defaults = quickView.default_in.map((place) => placeName(t, place, saved, accountName))

  async function remove(): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      await deleteQuickView(quickView.id)
    } catch (error) {
      // Deleted elsewhere meanwhile: gone all the same.
      if (!(error instanceof ApiRequestError && error.code === 'quick_view_not_found')) {
        setFailure(quickViewError(t, error))
        setBusy(false)
        return
      }
    }
    queryClient.setQueryData<QuickView[]>(QUICK_VIEWS_KEY, (before) => before?.filter((each) => each.id !== quickView.id))
    onDone()
  }

  return (
    <Dialog label={title} onCancel={onCancel}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy) {
            void remove()
          }
        }}
        className="flex w-80 max-w-full flex-col gap-3"
      >
        <h2 className="text-base font-medium">{title}</h2>
        {defaults.length > 0 && (
          <div className="text-sm">
            <p>{t('quickViews.deleteDefaults', { count: defaults.length })}</p>
            <ul className="mt-1 list-disc pl-5">
              {defaults.map((each) => (
                <li key={each}>{each}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-sm text-muted-foreground">{t('quickViews.deleteNote')}</p>
        {failure !== null && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        <Buttons
          cancel={t('quickViews.cancel')}
          confirm={t('quickViews.deleteConfirm')}
          disabled={busy}
          destructive
          onCancel={onCancel}
          cancelRef={cancel}
        />
      </form>
    </Dialog>
  )
}

/**
 * The quick view `place` (named `name`) opens with, chosen among the user's: *All*, the list whole,
 * or any of them, which is then offered there too. A new one can be made from here.
 */
export function DefaultQuickViewDialog({
  place,
  name,
  onCancel,
  onDone,
}: {
  place: Place
  name: string
  onCancel: () => void
  /** The name of the quick view the list opens with; `null`, whole. */
  onDone: (kept: string | null) => void
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const quickViews = useQuery(quickViewsQuery())
  const [chosen, setChosen] = useState<string | null>(null)
  const [making, setMaking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  if (quickViews.isPending) {
    return null
  }
  if (making) {
    return (
      <QuickViewDialog
        quickView={null}
        place={place}
        asDefault
        onCancel={onCancel}
        onDone={(made) => {
          // Made, but not as the default: the list opens as before.
          if (made.default_in.some((each) => isSamePlace(each, place))) {
            onDone(made.name)
          } else {
            onCancel()
          }
        }}
      />
    )
  }
  const title = t('quickViews.defaultTitle', { name })
  const current = defaultOf(quickViews.data, place)
  const value = chosen ?? String(current?.id ?? 'all')

  async function save(close: SheetClose): Promise<void> {
    setBusy(true)
    setFailure(null)
    const picked = quickViews.data?.find((each) => String(each.id) === value)
    try {
      queryClient.setQueryData(QUICK_VIEWS_KEY, await setDefaultQuickView(place, picked?.id ?? null))
      close(() => {
        onDone(picked?.name ?? null)
      })
    } catch (error) {
      setFailure(quickViewError(t, error))
      setBusy(false)
    }
  }

  return (
    <ResponsiveDialog label={title} busy={busy} onCancel={onCancel}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) {
              void save(close)
            }
          }}
          className="flex w-96 max-w-full flex-col gap-3"
        >
          <h2 className="text-base font-medium">{title}</h2>
          <p className="text-sm text-muted-foreground">{t('quickViews.defaultNote')}</p>
          {quickViews.isLoadingError ? (
            <p role="alert" className="text-sm text-destructive">
              {mailErrorMessage(t, quickViews.error, t('quickViews.failedToLoad'))}
            </p>
          ) : (
            <div className="max-h-[50dvh] overflow-y-auto in-data-sheet:max-h-none">
              <Choices
                legend={t('quickViews.opensWithLegend')}
                value={value}
                choices={[
                  { value: 'all', label: t('quickViews.allChoice') },
                  ...quickViews.data.map((each) => ({ value: String(each.id), label: each.name })),
                ]}
                onChange={setChosen}
              />
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start"
            disabled={busy}
            onClick={() => {
              setMaking(true)
            }}
          >
            <Plus aria-hidden="true" />
            {t('quickViews.new')}
          </Button>
          {failure !== null && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <Buttons
            cancel={t('quickViews.cancel')}
            confirm={t('quickViews.save')}
            disabled={busy || quickViews.isLoadingError}
            busy={busy}
            onCancel={() => {
              close()
            }}
          />
        </form>
      )}
    </ResponsiveDialog>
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
