import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiRequestError } from '@/api/http.ts'
import {
  addSavedText,
  changeSavedText,
  MAX_SAVED_TEXT_NAME,
  MAX_SAVED_TEXTS,
  removeSavedText,
  type SavedText,
  type SavedTextChange,
} from '@/api/saved-texts.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { mailErrorMessage } from '@/mail/messages.ts'
import { SAVED_TEXTS_KEY, savedTextsQuery } from '@/mail/queries.ts'
import { ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'
import { useUnsaved } from '@/settings/unsaved.ts'

// TipTap is most of the editor's weight: the settings load without it.
const RichEditor = lazy(() => import('@/mail/rich-editor.tsx').then((module) => ({ default: module.RichEditor })))

function savedTextErrorMessage(t: TFunction, failure: unknown, fallback: string): string {
  if (failure instanceof ApiRequestError) {
    switch (failure.code) {
      case 'saved_text_name_taken':
        return t('savedTexts.nameTaken')
      case 'saved_text_empty':
        return t('savedTexts.empty')
      case 'saved_text_not_found':
        return t('savedTexts.gone')
      case 'too_many':
        return t('savedTexts.tooMany', { count: MAX_SAVED_TEXTS })
    }
    // Its name is checked here: only its length is left to refuse.
    if (failure.status === 422) {
      return t('savedTexts.tooLong')
    }
  }
  return mailErrorMessage(t, failure, fallback)
}

type Open = { kind: 'new' } | { kind: 'edit' | 'remove'; id: number } | null

/** The user's saved texts: written, changed and removed here, one at a time in the composer's rich editor; the composer puts them in a message. */
export function SavedTextsSetting(): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = useQuery(savedTextsQuery())
  const savedTexts = query.data ?? []
  const [open, setOpen] = useState<Open>(null)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const newButton = useRef<HTMLButtonElement>(null)

  function show(next: Open): void {
    setOpen(next)
    setNotice(null)
    setFailure(null)
    if (next === null) {
      // The button that opened it may be gone: the one that stays takes the focus.
      requestAnimationFrame(() => newButton.current?.focus())
    }
  }

  async function changed(notify: string): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: SAVED_TEXTS_KEY })
    show(null)
    setNotice(notify)
  }

  async function remove({ id }: SavedText): Promise<void> {
    setRemoving(true)
    setFailure(null)
    try {
      await removeSavedText(id)
      await changed(t('savedTexts.removed'))
    } catch (error) {
      setFailure(savedTextErrorMessage(t, error, t('savedTexts.removeFailed')))
    } finally {
      setRemoving(false)
    }
  }

  const editor = (start: SavedTextChange, save: (change: SavedTextChange) => Promise<unknown>): ReactElement => (
    <SavedTextEditor
      start={start}
      save={save}
      onSaved={() => changed(t('savedTexts.saved'))}
      onCancel={() => {
        show(null)
      }}
    />
  )

  return (
    <SettingRow
      titleId="saved-texts-title"
      title={t('settings.sections.saved-texts.title')}
      description={<p>{t('savedTexts.intro')}</p>}
      control={
        <Button
          ref={newButton}
          type="button"
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          disabled={query.data === undefined || open !== null || savedTexts.length >= MAX_SAVED_TEXTS}
          onClick={() => {
            show({ kind: 'new' })
          }}
        >
          {t('savedTexts.new')}
        </Button>
      }
    >
      {query.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t('savedTexts.loadFailed')}
        </p>
      )}
      {open?.kind === 'new' && editor({ name: '', html: '' }, addSavedText)}
      {savedTexts.length > 0 && (
        <ul aria-labelledby="saved-texts-title" className="flex flex-col divide-y rounded-md border">
          {savedTexts.map((each) => (
            <li key={each.id} className="p-3">
              {open?.kind === 'edit' && open.id === each.id ? (
                editor(each, (change) => changeSavedText(each.id, change))
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium break-words">{each.name}</p>
                    <p className="truncate text-muted-foreground">{each.text}</p>
                  </div>
                  {open?.kind === 'remove' && open.id === each.id && (
                    <ConfirmRemoval
                      question={t('savedTexts.removeQuestion', { name: each.name })}
                      confirmLabel={t('savedTexts.remove')}
                      cancelLabel={t('savedTexts.cancel')}
                      pending={removing}
                      onConfirm={() => void remove(each)}
                      onCancel={() => {
                        show(null)
                      }}
                    />
                  )}
                  {open === null && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={ROW_BUTTON}
                        aria-label={t('savedTexts.editNamed', { name: each.name })}
                        onClick={() => {
                          show({ kind: 'edit', id: each.id })
                        }}
                      >
                        {t('settings.edit')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={ROW_BUTTON}
                        aria-label={t('savedTexts.removeNamed', { name: each.name })}
                        onClick={() => {
                          show({ kind: 'remove', id: each.id })
                        }}
                      >
                        {t('savedTexts.remove')}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-sm empty:hidden">
        {notice}
      </p>
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </SettingRow>
  )
}

function SavedTextEditor({
  start,
  save,
  onSaved,
  onCancel,
}: {
  start: SavedTextChange
  save: (change: SavedTextChange) => Promise<unknown>
  onSaved: () => Promise<void>
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation()
  const bodyLabelId = useId()
  const [name, setName] = useState(start.name)
  const [html, setHtml] = useState(start.html)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  /** Changed since it opened: leaving the settings asks first. */
  const [edited, setEdited] = useState(false)
  useUnsaved(edited)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    nameInput.current?.focus()
  }, [])

  function changed(): void {
    setEdited(true)
    setFailure(null)
  }

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (name.trim() === '') {
      setFailure(t('savedTexts.nameMissing'))
      return
    }
    setSaving(true)
    setFailure(null)
    try {
      await save({ name: name.trim(), html })
      await onSaved()
    } catch (error) {
      setFailure(savedTextErrorMessage(t, error, t('savedTexts.saveFailed')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <label className="flex flex-col gap-1 text-sm">
        {t('savedTexts.name')}
        <Input
          ref={nameInput}
          maxLength={MAX_SAVED_TEXT_NAME}
          readOnly={saving}
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            changed()
          }}
        />
      </label>
      <div className="flex flex-col gap-1">
        <span id={bodyLabelId} className="text-sm">
          {t('savedTexts.body')}
        </span>
        <Suspense fallback={<p className="text-sm text-muted-foreground">{t('savedTexts.loading')}</p>}>
          <RichEditor
            focusStart={false}
            labelId={bodyLabelId}
            html={start.html}
            inline={[]}
            locked={saving}
            onChange={(next) => {
              setHtml(next)
              changed()
            }}
            onFiles={() => {
              setFailure(t('savedTexts.noFiles'))
            }}
            placeholder={t('savedTexts.placeholder')}
          />
        </Suspense>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
          {t('savedTexts.save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" className={ROW_BUTTON} disabled={saving} onClick={onCancel}>
          {t('savedTexts.cancel')}
        </Button>
        {failure !== null && (
          <span role="alert" className="text-sm text-destructive">
            {failure}
          </span>
        )}
      </div>
    </form>
  )
}
