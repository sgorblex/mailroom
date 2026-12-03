import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'
import { cn } from '@/lib/utils.ts'
import type { FolderOption } from '@/mail/folder-options.ts'
import { FolderSearch } from '@/mail/folder-search.tsx'

import { folderLabel } from './describe.ts'
import type { FoldersState } from './folders.ts'
import { FILTERS_NS } from './i18n.ts'

export const selectClass = 'h-9 w-full rounded-md border bg-transparent px-2 text-sm aria-invalid:border-destructive'

/**
 * Picks one of the account's folders, from the searchable list (full screen on a phone). `null` is
 * no folder: "choose one" unless `noneLabel` names what none means (the trash action's default
 * folder). When the folders cannot be listed, the path is typed instead, its segments separated by
 * `/`; so it is for a rule set for all accounts, where an optional folder is the account's own by
 * role unless a path is chosen, and a path warns that an account without it fails the move.
 */
export function FolderPicker({
  id,
  label,
  folders,
  value,
  onChange,
  noneLabel,
  describedBy,
  invalid = false,
}: {
  id: string
  /** What the folder is for, naming the list. */
  label: string
  folders: FoldersState
  value: readonly string[] | null
  onChange: (path: string[] | null) => void
  noneLabel?: string
  describedBy?: string
  invalid?: boolean
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const chosen = value === null || value.length === 0 ? null : value

  if (folders.kind === 'all-accounts') {
    return (
      <AllAccountsFolder
        // A required folder and an optional one start apart: by path, and by role unless one is set.
        key={noneLabel === undefined ? 'required' : 'optional'}
        id={id}
        value={chosen}
        onChange={onChange}
        optional={noneLabel !== undefined}
        describedBy={describedBy}
        invalid={invalid}
      />
    )
  }
  if (folders.kind === 'failed') {
    return (
      <TypedFolder
        id={id}
        value={chosen}
        onChange={onChange}
        required={noneLabel === undefined}
        describedBy={describedBy}
        invalid={invalid}
      />
    )
  }

  const paths = folders.kind === 'loaded' ? folders.paths : []
  return (
    <ListedFolder
      id={id}
      label={label}
      paths={paths}
      value={chosen}
      onChange={onChange}
      placeholder={
        folders.kind === 'loading'
          ? t('filters.foldersLoading')
          : folders.kind === 'no-account'
            ? t('filters.chooseAccountFirst')
            : (noneLabel ?? t('filters.chooseFolder'))
      }
      optional={noneLabel !== undefined}
      disabled={folders.kind === 'loading' || folders.kind === 'no-account'}
      describedBy={describedBy}
      invalid={invalid}
    />
  )
}

const NONE = ''

/**
 * The listed folders behind a button that shows the choice: it opens them searchable, full screen
 * on a phone, so a long list never makes the form tall. An optional folder lists "none" first
 * (`placeholder` naming it).
 */
function ListedFolder({
  id,
  label,
  paths,
  value,
  onChange,
  placeholder,
  optional,
  disabled,
  describedBy,
  invalid,
}: {
  id: string
  label: string
  paths: readonly (readonly string[])[]
  value: readonly string[] | null
  onChange: (path: string[] | null) => void
  placeholder: string
  optional: boolean
  disabled: boolean
  describedBy: string | undefined
  invalid: boolean
}): ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const choiceId = useId()
  const key = (path: readonly string[]): string => JSON.stringify(path)
  const option = (path: readonly string[]): FolderOption => ({
    id: key(path),
    label: path.at(-1) ?? '',
    title: folderLabel(path),
    ...(path.length > 1 ? { within: folderLabel(path.slice(0, -1)) } : {}),
  })
  // A folder gone from the server still shows, so the stored choice is not silently changed.
  const gone = value !== null && !paths.some((path) => key(path) === key(value)) ? [option(value)] : []
  const options = [
    ...(optional ? [{ id: NONE, label: placeholder }] : []),
    ...gone,
    ...paths.map(option),
  ]
  return (
    <>
      <Button
        id={id}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        // Its label names it; the choice it shows is read after, as a select's value would be.
        aria-describedby={describedBy === undefined ? choiceId : `${choiceId} ${describedBy}`}
        aria-invalid={invalid}
        disabled={disabled}
        className={cn('w-full justify-between px-2 font-normal', value === null && 'text-muted-foreground')}
        onClick={() => {
          setOpen(true)
        }}
      >
        <span id={choiceId} className="min-w-0 truncate">
          {value === null ? placeholder : folderLabel(value)}
        </span>
        <ChevronDown aria-hidden="true" className="opacity-50" />
      </Button>
      {open && (
        <ResponsiveDialog
          label={label}
          full={{ closeLabel: t('folderSearch.close') }}
          onCancel={() => {
            setOpen(false)
          }}
        >
          {(close) => (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <h2 className="text-base font-medium max-md:sr-only">{label}</h2>
              <FolderSearch
                label={label}
                options={options}
                initial={value === null ? NONE : key(value)}
                className="max-h-[60dvh] max-md:max-h-none max-md:flex-1"
                onChoose={(chosen) => {
                  onChange(chosen.id === NONE ? null : (JSON.parse(chosen.id) as string[]))
                  close()
                }}
              />
              {/* A phone's sheet has its close button at its top. */}
              <div className="flex justify-end max-md:hidden">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    close()
                  }}
                >
                  {t('folderSearch.close')}
                </Button>
              </div>
            </div>
          )}
        </ResponsiveDialog>
      )}
    </>
  )
}

/**
 * A folder for a rule set for all accounts: by role (an optional folder left out) or by a typed
 * path, with the warning that an account without that folder fails the move.
 */
function AllAccountsFolder({
  id,
  value,
  onChange,
  optional,
  describedBy,
  invalid,
}: {
  id: string
  value: readonly string[] | null
  onChange: (path: string[] | null) => void
  optional: boolean
  describedBy: string | undefined
  invalid: boolean
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const warningId = useId()
  const [byPath, setByPath] = useState(!optional || value !== null)
  const described = optional || describedBy === undefined ? warningId : `${describedBy} ${warningId}`
  return (
    <div className="flex flex-col gap-2">
      {optional && (
        <select
          id={id}
          aria-describedby={describedBy}
          className={selectClass}
          value={byPath ? 'path' : 'role'}
          onChange={(event) => {
            const path = event.target.value === 'path'
            setByPath(path)
            if (!path) {
              onChange(null)
            }
          }}
        >
          <option value="role">{t('filters.allAccounts.byRole')}</option>
          <option value="path">{t('filters.allAccounts.byPath')}</option>
        </select>
      )}
      {byPath && (
        <>
          <TypedFolder
            id={optional ? `${id}-path` : id}
            label={optional ? t('filters.allAccounts.path') : undefined}
            value={value}
            onChange={onChange}
            required
            describedBy={described}
            invalid={invalid}
          />
          <p id={warningId} className="text-sm text-muted-foreground">
            {t('filters.allAccounts.pathWarning')}
          </p>
        </>
      )}
    </div>
  )
}

function segmentsOf(text: string): string[] | null {
  const segments = text.split('/').filter((segment) => segment !== '')
  return segments.length === 0 ? null : segments
}

/**
 * A folder path typed as text, its segments separated by `/`. The text is kept as typed, so a
 * trailing `/` stays while the next segment is on its way.
 */
function TypedFolder({
  id,
  label,
  value,
  onChange,
  required,
  describedBy,
  invalid,
}: {
  id: string
  /** Its own label, when no `<label>` names `id`. */
  label?: string
  value: readonly string[] | null
  onChange: (path: string[] | null) => void
  required: boolean
  describedBy: string | undefined
  invalid: boolean
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const joined = value === null ? '' : value.join('/')
  const [text, setText] = useState(joined)
  // A value changed from outside (another type of action, say) shows as it is.
  const shown = (segmentsOf(text)?.join('/') ?? '') === joined ? text : joined
  return (
    <Input
      id={id}
      aria-label={label}
      aria-describedby={describedBy}
      aria-invalid={invalid}
      required={required}
      placeholder={t('filters.folderTyped')}
      autoCapitalize="none"
      spellCheck={false}
      value={shown}
      onChange={(event) => {
        setText(event.target.value)
        onChange(segmentsOf(event.target.value))
      }}
    />
  )
}
