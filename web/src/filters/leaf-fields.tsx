import { X } from 'lucide-react'
import { useContext, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'

import { argLabel, choiceLabel } from './describe.ts'
import { FolderPicker, selectClass } from './folder-picker.tsx'
import { useFolders, type FoldersState } from './folders.ts'
import { todayIso, type Args } from './spec.ts'
import { TargetAccountsContext } from './targets.ts'
import { initialArg, takesAccount, type ArgDef, type LeafDef } from './vocabulary.ts'
import { FILTERS_NS } from './i18n.ts'
import { tagOfKeyword, useTags } from './tag-names.ts'

/** The argument fields of one leaf, as its definition in the schema lists them. */
export function LeafFields({
  idPrefix,
  defs,
  type,
  args,
  folders,
  onChange,
}: {
  idPrefix: string
  defs: LeafDef[]
  type: string
  args: Args
  folders: FoldersState
  onChange: (args: Args) => void
}): ReactElement | null {
  const { t } = useTranslation(FILTERS_NS)
  const def = defs.find((candidate) => candidate.type === type)
  if (def === undefined) {
    return <p className="text-sm text-destructive">{t('filters.tree.unknownType', { type })}</p>
  }
  if (def.args.length === 0) {
    return null
  }
  if (takesAccount(def)) {
    return <TargetFields idPrefix={idPrefix} def={def} args={args} onChange={onChange} />
  }
  return <Fields idPrefix={idPrefix} def={def} args={args} folders={folders} onChange={onChange} />
}

/** The fields of a leaf that takes another account: its folders are that account's. */
function TargetFields({
  idPrefix,
  def,
  args,
  onChange,
}: {
  idPrefix: string
  def: LeafDef
  args: Args
  onChange: (args: Args) => void
}): ReactElement {
  const targets = useContext(TargetAccountsContext)
  const account = def.args.find((arg) => arg.field.kind === 'account')
  const chosen = account === undefined ? undefined : args[account.name]
  // A target no longer the user's has no folders to list.
  const listed = targets.some((target) => target.id === chosen)
  const folders = useFolders(listed && typeof chosen === 'number' ? chosen : null)
  return <Fields idPrefix={idPrefix} def={def} args={args} folders={folders} onChange={onChange} />
}

function Fields({
  idPrefix,
  def,
  args,
  folders,
  onChange,
}: {
  idPrefix: string
  def: LeafDef
  args: Args
  folders: FoldersState
  onChange: (args: Args) => void
}): ReactElement {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {def.args.map((arg) => (
        <ArgField
          key={arg.name}
          id={`${idPrefix}-${arg.name}`}
          arg={arg}
          value={args[arg.name]}
          folders={folders}
          onChange={(value) => {
            const next = { ...args, [arg.name]: value }
            if (arg.field.kind === 'account') {
              // A folder chosen in the account before is not one of this one's.
              for (const other of def.args) {
                if (other.field.kind === 'folder') {
                  next[other.name] = initialArg(other, todayIso())
                }
              }
            }
            onChange(next)
          }}
        />
      ))}
    </div>
  )
}

function ArgField({
  id,
  arg,
  value,
  folders,
  onChange,
}: {
  id: string
  arg: ArgDef
  value: unknown
  folders: FoldersState
  onChange: (value: unknown) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const label = argLabel(t, arg.name)
  const field = arg.field

  if (field.kind === 'boolean') {
    return (
      <label className="flex items-center gap-2 self-end text-sm">
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          onChange={(event) => {
            onChange(event.target.checked)
          }}
        />
        {label}
      </label>
    )
  }

  if (field.kind === 'textList') {
    return (
      <TextListField
        id={id}
        label={label}
        value={Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []}
        maxItems={field.maxItems}
        onChange={onChange}
      />
    )
  }

  let input: ReactElement
  switch (field.kind) {
    case 'unknown':
      return (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{label}</span>
          <p className="text-sm text-muted-foreground">{t('filters.tree.unknownArg')}</p>
        </div>
      )
    case 'folder':
      input = (
        <FolderPicker
          id={id}
          label={label}
          folders={folders}
          value={Array.isArray(value) ? value.map(String) : null}
          noneLabel={field.optional ? t('filters.folderDefault') : undefined}
          onChange={(path) => {
            onChange(path ?? (field.optional ? undefined : []))
          }}
        />
      )
      break
    case 'account':
      input = <AccountSelect id={id} value={value} onChange={onChange} />
      break
    case 'tag':
      input = <TagSelect id={id} value={value} onChange={onChange} />
      break
    case 'choice':
      input = (
        <select
          id={id}
          className={selectClass}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value)
          }}
        >
          {field.options.map((option) => (
            <option key={option} value={option}>
              {choiceLabel(t, option)}
            </option>
          ))}
        </select>
      )
      break
    case 'integer':
      input = (
        <Input
          id={id}
          type="number"
          required={arg.required}
          min={field.minimum}
          max={field.maximum}
          step={1}
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? undefined : Number(event.target.value))
          }}
        />
      )
      break
    case 'date':
      input = (
        <Input
          id={id}
          type="date"
          required={arg.required}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? undefined : event.target.value)
          }}
        />
      )
      break
    case 'text':
      input = (
        <Input
          id={id}
          required={arg.required}
          autoCapitalize="none"
          spellCheck={false}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value === '' && !arg.required ? undefined : event.target.value)
          }}
        />
      )
      break
  }
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {input}
    </div>
  )
}

/** Entries a list shows before it offers to narrow them by a search. */
const LIST_SEARCH_FROM = 8

/**
 * A list of texts (a filter's addresses, say): each removable on its own, more added from a box
 * that takes several at once, separated by spaces, commas or semicolons; a text already in the
 * list, in any case, is not added twice. A long list can be narrowed by a search.
 */
function TextListField({
  id,
  label,
  value,
  maxItems,
  onChange,
}: {
  id: string
  label: string
  value: string[]
  maxItems: number | undefined
  onChange: (value: unknown) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const [draft, setDraft] = useState('')
  const [search, setSearch] = useState('')
  const room = maxItems === undefined ? Infinity : maxItems - value.length
  const known = new Set(value.map((item) => item.toLowerCase()))
  const typed = draft.split(/[\s,;]+/).filter((item) => item !== '')
  const fresh = typed.filter(
    (item, index) => !known.has(item.toLowerCase()) && typed.findIndex((other) => other.toLowerCase() === item.toLowerCase()) === index,
  )

  function add(): void {
    if (fresh.length === 0 || fresh.length > room) {
      return
    }
    onChange([...value, ...fresh])
    setDraft('')
  }

  const needle = search.trim().toLowerCase()
  // By place, so a list holding an item twice (set through the API) still lists and removes each.
  const indexed = value.map((item, index) => ({ item, index }))
  const shown = needle === '' ? indexed : indexed.filter(({ item }) => item.toLowerCase().includes(needle))
  return (
    <fieldset className="flex flex-col gap-2 sm:col-span-2">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      {value.length > LIST_SEARCH_FROM && (
        <Input
          type="search"
          aria-label={t('filters.list.search', { name: label })}
          placeholder={t('filters.list.searchPlaceholder')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
          }}
        />
      )}
      {value.length > 0 && (
        <ul aria-label={label} className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-md border text-sm">
          {shown.map(({ item, index }) => (
            <li key={index} className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
              <span className="min-w-0 break-all">{item}</span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('filters.list.remove', { item })}
                onClick={() => {
                  onChange(value.filter((_, other) => other !== index))
                }}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-3 py-1 text-muted-foreground">{t('filters.list.noMatch')}</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          id={id}
          autoCapitalize="none"
          spellCheck={false}
          aria-label={t('filters.list.addTo', { name: label })}
          placeholder={t('filters.list.addPlaceholder')}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
        />
        <Button type="button" variant="outline" disabled={fresh.length === 0 || fresh.length > room} onClick={add}>
          {t('filters.list.add')}
        </Button>
      </div>
      {fresh.length > room && <p className="text-sm text-destructive">{t('filters.list.full', { max: maxItems })}</p>}
    </fieldset>
  )
}

/** Picks another of the user's accounts; a stored one no longer among them still shows, as removed. */
function AccountSelect({
  id,
  value,
  onChange,
}: {
  id: string
  value: unknown
  onChange: (value: unknown) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const targets = useContext(TargetAccountsContext)
  const chosen = typeof value === 'number' ? value : null
  const known = chosen === null || targets.some((account) => account.id === chosen)
  return (
    <select
      id={id}
      required
      className={selectClass}
      value={chosen === null ? '' : String(chosen)}
      onChange={(event) => {
        onChange(event.target.value === '' ? undefined : Number(event.target.value))
      }}
    >
      <option value="">{t('filters.chooseAccount')}</option>
      {!known && <option value={String(chosen)}>{t('accounts.unknown', { ns: 'common' })}</option>}
      {targets.map((account) => (
        <option key={account.id} value={String(account.id)}>
          {account.display_name}
        </option>
      ))}
    </select>
  )
}

/**
 * Picks one of the user's tags, kept by its keyword; a keyword none of them has (a tag made in
 * another app, or the tags not read) still shows, as it is.
 */
function TagSelect({
  id,
  value,
  onChange,
}: {
  id: string
  value: unknown
  onChange: (value: unknown) => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const tags = useTags()
  const chosen = typeof value === 'string' && value !== '' ? value : null
  const held = chosen === null ? undefined : tagOfKeyword(tags, chosen)
  return (
    <select
      id={id}
      required
      className={selectClass}
      value={held?.keyword ?? chosen ?? ''}
      onChange={(event) => {
        onChange(event.target.value === '' ? undefined : event.target.value)
      }}
    >
      <option value="">{t('filters.chooseTag')}</option>
      {chosen !== null && held === undefined && <option value={chosen}>{chosen}</option>}
      {tags.map((tag) => (
        <option key={tag.id} value={tag.keyword}>
          {tag.name}
        </option>
      ))}
    </select>
  )
}
