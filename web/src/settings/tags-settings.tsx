import { useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'

import { ApiRequestError } from '@/api/http.ts'
import { changeTag, createTag, deleteTag, MAX_TAG_NAME, MAX_TAGS, reorderTags, TAG_COLOURS, type Tag, type TagColour } from '@/api/tags.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { TAGS_KEY, tagsQuery } from '@/mail/queries.ts'
import { TagChip } from '@/mail/tag-chips.tsx'
import { ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

/** A refused change of a tag in the reader's language. */
function tagErrorMessage(t: TFunction, failure: unknown): string {
  if (failure instanceof ApiRequestError) {
    switch (failure.code) {
      case 'tag_exists':
        return t('tagSettings.errors.exists')
      case 'too_many':
        return t('tagSettings.errors.tooMany', { count: MAX_TAGS })
      case 'invalid_argument':
        return t('tagSettings.errors.invalidName', { max: MAX_TAG_NAME })
      case 'tag_in_use': {
        const ruleSets = failure.field('rule_sets')
        const names = Array.isArray(ruleSets)
          ? ruleSets.flatMap((each: unknown) =>
              typeof each === 'object' && each !== null && 'name' in each && typeof each.name === 'string' ? [each.name] : [],
            )
          : []
        return t('tagSettings.errors.inUse', { names: names.join(', ') })
      }
      default:
        break
    }
  }
  return t('tagSettings.errors.failed')
}

/**
 * The user's tags (`docs/requirements/tags.md`): made, renamed, coloured, ordered and deleted
 * here; the mail screen tags messages with them.
 */
export function TagsSetting(): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = useQuery(tagsQuery())
  const tags = query.data ?? []
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Where the focus goes once a form or a row it was in is gone: a tag's Edit, or New.
  const [focusing, setFocusing] = useState<number | 'new' | null>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const editButtons = useRef(new Map<number, HTMLButtonElement>())

  useEffect(() => {
    const target = focusing === 'new' ? newButton.current : focusing === null ? null : (editButtons.current.get(focusing) ?? null)
    if (target !== null) {
      target.focus()
      setFocusing(null)
    }
  }, [focusing, query.data, editing])

  async function act(run: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      await run()
      return true
    } catch (failure) {
      setError(tagErrorMessage(t, failure))
      return false
    } finally {
      setBusy(false)
      void queryClient.invalidateQueries({ queryKey: TAGS_KEY })
    }
  }

  function move(at: number, to: number): void {
    if (to < 0 || to >= tags.length) {
      return
    }
    const ids = tags.map((tag) => tag.id)
    const [moved] = ids.splice(at, 1)
    if (moved !== undefined) {
      ids.splice(to, 0, moved)
      void act(async () => {
        queryClient.setQueryData(TAGS_KEY, await reorderTags(ids))
      })
    }
  }

  function closeForm(focus: number | 'new'): void {
    setEditing(null)
    setFocusing(focus)
  }

  return (
    <SettingRow
      titleId="tags-title"
      title={t('settings.sections.tags.title')}
      description={<p>{t('tagSettings.intro')}</p>}
      control={
        <Button
          ref={newButton}
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          disabled={query.data === undefined || tags.length >= MAX_TAGS}
          aria-expanded={editing === 'new'}
          onClick={() => {
            setEditing(editing === 'new' ? null : 'new')
            setError(null)
          }}
        >
          {t('tagSettings.new')}
        </Button>
      }
    >
      {query.status === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          {t('tagSettings.loadFailed')}
        </p>
      )}
      {editing === 'new' && (
        <TagForm
          busy={busy}
          onCancel={() => {
            closeForm('new')
          }}
          onSave={(name, colour) =>
            void act(() => createTag(name, colour)).then((done) => {
              if (done) {
                closeForm('new')
              }
            })
          }
        />
      )}
      {query.status === 'success' && tags.length === 0 && editing !== 'new' && (
        <p className="text-sm text-muted-foreground">{t('tagSettings.none')}</p>
      )}
      {tags.length > 0 && (
        <ol aria-label={t('settings.sections.tags.title')} className="flex flex-col divide-y rounded-lg border">
          {tags.map((tag, at) =>
            editing === tag.id ? (
              <li key={tag.id} className="p-3">
                <TagForm
                  tag={tag}
                  busy={busy}
                  onCancel={() => {
                    closeForm(tag.id)
                  }}
                  onSave={(name, colour) => {
                    if (name === tag.name && colour === tag.colour) {
                      closeForm(tag.id)
                      return
                    }
                    const changes = { name: name === tag.name ? undefined : name, colour: colour === tag.colour ? undefined : colour }
                    void act(() => changeTag(tag.id, changes)).then((done) => {
                      if (done) {
                        closeForm(tag.id)
                      }
                    })
                  }}
                />
              </li>
            ) : (
              <TagRow
                key={tag.id}
                tag={tag}
                first={at === 0}
                last={at === tags.length - 1}
                busy={busy}
                editRef={(button) => {
                  if (button === null) {
                    editButtons.current.delete(tag.id)
                  } else {
                    editButtons.current.set(tag.id, button)
                  }
                }}
                onMove={(by) => {
                  move(at, at + by)
                }}
                onEdit={() => {
                  setEditing(tag.id)
                  setError(null)
                }}
                onDelete={() => {
                  // The focus goes to the next tag's Edit, else the one before, else New.
                  const neighbour = tags[at + 1] ?? tags[at - 1]
                  void act(() => deleteTag(tag.id)).then((done) => {
                    if (done) {
                      setFocusing(neighbour?.id ?? 'new')
                    }
                  })
                }}
              />
            ),
          )}
        </ol>
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t('tagSettings.deleteNote')}</p>
    </SettingRow>
  )
}

/** A tag in the list: its chip, moving it up and down, Edit, and Delete once confirmed. */
function TagRow({
  tag,
  first,
  last,
  busy,
  editRef,
  onMove,
  onEdit,
  onDelete,
}: {
  tag: Tag
  first: boolean
  last: boolean
  busy: boolean
  editRef: (button: HTMLButtonElement | null) => void
  onMove: (by: -1 | 1) => void
  onEdit: () => void
  onDelete: () => void
}): ReactElement {
  const { t } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const deleteButton = useRef<HTMLButtonElement>(null)
  if (confirming) {
    return (
      <li className="p-3">
        <ConfirmRemoval
          question={t('tagSettings.deleteQuestion', { name: tag.name })}
          confirmLabel={t('tagSettings.delete')}
          cancelLabel={t('tagSettings.cancel')}
          pending={busy}
          onConfirm={onDelete}
          onCancel={() => {
            setConfirming(false)
            requestAnimationFrame(() => deleteButton.current?.focus())
          }}
        />
      </li>
    )
  }
  return (
    <li className="flex flex-wrap items-center gap-2 p-3">
      <TagChip tag={tag} className="mr-auto text-sm" />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={t('tagSettings.up', { name: tag.name })}
        // Not `disabled`, which would drop the focus of who just moved it to the end.
        aria-disabled={first || busy}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!first && !busy) {
            onMove(-1)
          }
        }}
      >
        <ArrowUp aria-hidden />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={t('tagSettings.down', { name: tag.name })}
        aria-disabled={last || busy}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!last && !busy) {
            onMove(1)
          }
        }}
      >
        <ArrowDown aria-hidden />
      </Button>
      <Button
        ref={editRef}
        type="button"
        size="sm"
        variant="outline"
        className={ROW_BUTTON}
        aria-label={t('tagSettings.editOne', { name: tag.name })}
        disabled={busy}
        onClick={onEdit}
      >
        {t('tagSettings.edit')}
      </Button>
      <Button
        ref={deleteButton}
        type="button"
        size="sm"
        variant="outline"
        className={ROW_BUTTON}
        aria-label={t('tagSettings.deleteOne', { name: tag.name })}
        disabled={busy}
        onClick={() => {
          setConfirming(true)
        }}
      >
        {t('tagSettings.delete')}
      </Button>
    </li>
  )
}

/** A tag's name and colour, to make it or change them. */
function TagForm({
  tag,
  busy,
  onSave,
  onCancel,
}: {
  tag?: Tag
  busy: boolean
  onSave: (name: string, colour: TagColour) => void
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation()
  const prefix = useId()
  const [name, setName] = useState(tag?.name ?? '')
  const [colour, setColour] = useState<TagColour>(tag?.colour ?? 'blue')

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault()
    const trimmed = name.trim()
    if (trimmed !== '') {
      onSave(trimmed, colour)
    }
  }

  return (
    <form aria-label={tag === undefined ? t('tagSettings.new') : t('tagSettings.editOne', { name: tag.name })} className="flex flex-col gap-3 text-sm" onSubmit={submit}>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${prefix}-name`} className="text-muted-foreground">
          {t('tagSettings.name')}
        </label>
        <Input
          id={`${prefix}-name`}
          required
          maxLength={MAX_TAG_NAME}
          className="max-w-64"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-muted-foreground">{t('tagSettings.colour')}</legend>
        <div className="flex flex-wrap gap-2">
          {TAG_COLOURS.map((each) => (
            <label key={each} className="flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-1 has-checked:border-ring">
              <input
                type="radio"
                name={`${prefix}-colour`}
                value={each}
                checked={colour === each}
                onChange={() => {
                  setColour(each)
                }}
              />
              <TagChip tag={{ name: t(`tagSettings.colours.${each}`), colour: each }} />
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || name.trim() === ''}>
          {t('tagSettings.save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('tagSettings.cancel')}
        </Button>
      </div>
    </form>
  )
}
