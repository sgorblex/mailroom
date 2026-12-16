import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { AccountId } from '@/api/accounts.ts'
import {
  getFilterSchema,
  importDraft,
  importFilters,
  MAX_IMPORT_LENGTH,
  type ImportDraft,
  type ImportFormat,
  type RuleSet,
} from '@/api/filters.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'

import { describeSpec, folderLabel, type Wording } from './describe.ts'
import { FILTERS_NS } from './i18n.ts'
import { filterErrorMessage, skippedReason } from './messages.ts'
import { readSpec } from './spec.ts'
import { readVocabulary, type Vocabulary } from './vocabulary.ts'
import { useTagName } from './tag-names.ts'

const FORMATS: readonly ImportFormat[] = ['sieve', 'thunderbird']

/** The draft read, with the schema's vocabulary to word its filters (`null` when it could not be read). */
interface Preview {
  draft: ImportDraft
  vocabulary: Vocabulary | null
}

/**
 * Another mail client's filters brought into the account: a Sieve script or Thunderbird's filter
 * file, picked or pasted, read into a preview of the filters it makes and the rules it cannot, and
 * created on confirming as one disabled rule set on the account's INBOX, handed to `onImported`.
 */
export function ImportFiltersDialog({
  accountId,
  accountName,
  onImported,
  onCancel,
}: {
  accountId: AccountId
  accountName: string
  onImported: (ruleSet: RuleSet) => void
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation(FILTERS_NS)
  const [format, setFormat] = useState<ImportFormat>('sieve')
  const [text, setText] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const prefix = useId()
  const title = t('filters.import.title', { account: accountName })
  const shownName = name ?? t(`filters.import.defaultName.${format}`)
  // Once sent, an import lands whatever the dialog does: it stays until it is answered.
  const cancel = (): void => {
    if (!busy) {
      onCancel()
    }
  }

  async function readFile(file: File | undefined): Promise<void> {
    if (file === undefined) {
      return
    }
    if (file.size > MAX_IMPORT_LENGTH) {
      setProblem(t('filters.import.tooLong', { max: MAX_IMPORT_LENGTH / 1024 }))
      return
    }
    try {
      setText(await file.text())
    } catch {
      setProblem(t('filters.import.readFailed'))
      return
    }
    setProblem(null)
    setPreview(null)
  }

  async function read(): Promise<void> {
    if (busy) {
      return
    }
    if (text.trim() === '') {
      setProblem(t('filters.import.empty'))
      return
    }
    if (text.length > MAX_IMPORT_LENGTH) {
      setProblem(t('filters.import.tooLong', { max: MAX_IMPORT_LENGTH / 1024 }))
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const [draft, schema] = await Promise.all([importDraft(accountId, format, text), getFilterSchema().catch(() => null)])
      let vocabulary: Vocabulary | null = null
      try {
        vocabulary = schema === null ? null : readVocabulary(schema)
      } catch {
        vocabulary = null
      }
      setPreview({ draft, vocabulary })
      // The Preview button gives way to the preview: focus goes to its first heading.
      requestAnimationFrame(() => document.getElementById(`${prefix}-preview`)?.focus())
    } catch (failure) {
      setProblem(filterErrorMessage(t, failure, t('filters.import.readFailed')))
    } finally {
      setBusy(false)
    }
  }

  async function create(): Promise<void> {
    if (busy) {
      return
    }
    if (shownName.trim() === '') {
      setProblem(t('filters.import.nameMissing'))
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      onImported(await importFilters(accountId, format, text, shownName.trim()))
    } catch (failure) {
      setProblem(filterErrorMessage(t, failure, t('filters.import.failed')))
      setBusy(false)
    }
  }

  return (
    <Dialog label={title} size="lg" onCancel={cancel}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          void (preview === null ? read() : create())
        }}
      >
        <h2 className="text-base font-semibold">{title}</h2>
        {preview === null ? (
          <>
            <p className="text-sm text-muted-foreground">{t('filters.import.hint')}</p>
            <fieldset className="flex flex-col gap-1" disabled={busy}>
              <legend className="mb-1 text-sm font-medium">{t('filters.import.format')}</legend>
              {FORMATS.map((each) => (
                <div key={each} className="flex items-start gap-2 text-sm">
                  <input
                    id={`${prefix}-${each}`}
                    type="radio"
                    name={`${prefix}-format`}
                    className="mt-1"
                    aria-describedby={`${prefix}-${each}-hint`}
                    checked={format === each}
                    onChange={() => {
                      setFormat(each)
                      setProblem(null)
                    }}
                  />
                  <div className="flex flex-col">
                    <label htmlFor={`${prefix}-${each}`}>{t(`filters.import.formats.${each}`)}</label>
                    <p id={`${prefix}-${each}-hint`} className="text-muted-foreground">
                      {t(`filters.import.formatHints.${each}`)}
                    </p>
                  </div>
                </div>
              ))}
            </fieldset>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${prefix}-file`} className="text-sm">
                {t('filters.import.file')}
              </label>
              <Input
                id={`${prefix}-file`}
                type="file"
                accept={format === 'sieve' ? '.sieve,.siv,.txt,text/plain' : '.dat,text/plain'}
                disabled={busy}
                onChange={(event) => void readFile(event.target.files?.[0])}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${prefix}-text`} className="text-sm">
                {t('filters.import.text')}
              </label>
              <Textarea
                id={`${prefix}-text`}
                rows={8}
                spellCheck={false}
                className="font-mono text-xs"
                value={text}
                disabled={busy}
                onChange={(event) => {
                  setText(event.target.value)
                }}
              />
            </div>
          </>
        ) : (
          <PreviewList preview={preview} headingId={`${prefix}-preview`} />
        )}
        {preview !== null && preview.draft.filters.length > 0 && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-name`} className="text-sm">
              {t('filters.import.name')}
            </label>
            <Input
              id={`${prefix}-name`}
              value={shownName}
              maxLength={200}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />
            <p className="text-sm text-muted-foreground">{t('filters.import.createsHint')}</p>
          </div>
        )}
        {problem !== null && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" aria-disabled={busy} onClick={cancel}>
            {t('filters.cancel')}
          </Button>
          {preview !== null && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setPreview(null)
                setProblem(null)
              }}
            >
              {t('filters.import.back')}
            </Button>
          )}
          {preview === null ? (
            <Button type="submit" size="sm" aria-disabled={busy}>
              {t(busy ? 'filters.import.reading' : 'filters.import.preview')}
            </Button>
          ) : (
            preview.draft.filters.length > 0 && (
              <Button type="submit" size="sm" aria-disabled={busy}>
                {t(busy ? 'filters.import.importing' : 'filters.import.confirm', {
                  count: preview.draft.filters.length,
                })}
              </Button>
            )
          )}
        </div>
      </form>
    </Dialog>
  )
}

/** The filters an import would create, each worded, and the rules it leaves out with why. */
function PreviewList({ preview, headingId }: { preview: Preview; headingId: string }): ReactElement {
  const { t, i18n } = useTranslation(FILTERS_NS)
  const { draft, vocabulary } = preview
  const tagName = useTagName()
  const wording: Wording | null = vocabulary === null ? null : { t, language: i18n.language, vocabulary, tagName }
  const summary = (spec: Record<string, unknown>): string | null => {
    if (wording === null) {
      return null
    }
    try {
      return describeSpec(wording, readSpec(spec))
    } catch {
      return null
    }
  }

  return (
    <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto">
      {draft.filters.length === 0 ? (
        <p id={headingId} tabIndex={-1} className="text-sm">
          {t('filters.import.none')}
        </p>
      ) : (
        <section className="flex flex-col gap-1">
          <h3 id={headingId} tabIndex={-1} className="text-sm font-medium">
            {t('filters.import.filters', { count: draft.filters.length })}
          </h3>
          <ol aria-label={t('filters.import.filters', { count: draft.filters.length })} className="flex flex-col divide-y rounded-md border text-sm">
            {draft.filters.map((filter, index) => (
              <li key={index} className="flex flex-col gap-0.5 px-3 py-2">
                <span className="font-medium">
                  {filter.name}
                  {!filter.enabled && <span className="font-normal text-muted-foreground"> · {t('filters.import.off')}</span>}
                </span>
                {summary(filter.spec) !== null && <span className="text-muted-foreground">{summary(filter.spec)}</span>}
                {filter.left_out.length > 0 && (
                  <span className="text-muted-foreground">{t('filters.import.leftOut', { actions: filter.left_out.join(', ') })}</span>
                )}
                {filter.missing_folders.length > 0 && (
                  <span className="text-muted-foreground">
                    {t('filters.import.missingFolders', {
                      count: filter.missing_folders.length,
                      folders: filter.missing_folders.map(folderLabel).join(', '),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {draft.skipped.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('filters.import.skipped', { count: draft.skipped.length })}</h3>
          <ul aria-label={t('filters.import.skipped', { count: draft.skipped.length })} className="flex flex-col divide-y rounded-md border text-sm">
            {draft.skipped.map((rule, index) => (
              <li key={index} className="flex flex-col gap-0.5 px-3 py-2">
                <span className="font-medium">{rule.name}</span>
                <span className="text-muted-foreground">{skippedReason(t, rule)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
