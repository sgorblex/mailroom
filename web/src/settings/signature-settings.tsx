import { useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import {
  accountSignatures,
  addSignature,
  changeSignature,
  removeSignature,
  type Account,
  type AccountId,
  type IdentitySignatures,
  type Signature,
  type SignatureChange,
} from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { ACCOUNT_NOT_FOUND, mailErrorMessage } from '@/mail/messages.ts'
import { READ_ON_MOUNT, signaturesKey } from '@/mail/queries.ts'
import { signatureFrame, signatureWords } from '@/mail/signature-frame.ts'
import { isEditable } from '@/mail/signature.ts'
import { EditorRow, ROW_BUTTON } from '@/settings/setting-row.tsx'
import { useUnsaved } from '@/settings/unsaved.ts'

// TipTap is most of the editor's weight: the settings load without it.
const RichEditor = lazy(() => import('@/mail/rich-editor.tsx').then((module) => ({ default: module.RichEditor })))

const MAX_NAME = 60
/** Of a signature's images together, as the server counts them. */
const MAX_IMAGE_KB = 100

function signatureErrorMessage(t: TFunction, failure: unknown, fallback: string): string {
  if (failure instanceof ApiRequestError) {
    switch (failure.code) {
      case 'signature_name_taken':
        return t('signatures.nameTaken')
      case 'signature_empty':
        return t('signatures.empty')
      case 'signature_too_long':
        return t('signatures.tooLong')
      case 'signature_images_too_large':
        return t('signatures.imagesTooLarge', { limit: MAX_IMAGE_KB })
      case 'too_many_signatures':
        return t('signatures.tooMany')
      case 'signature_not_found':
        return t('signatures.gone')
    }
  }
  return mailErrorMessage(t, failure, fallback)
}

/**
 * An account's signatures, a row of its page: each identity's by name, one edited at a time in the
 * composer's rich editor, small images in it embedded; one that editor cannot hold is shown as it is,
 * and kept so. Messages from the identity start with its default, below where the text goes and above
 * a quote.
 */
export function AccountSignatures({ account }: { account: Account }): ReactElement {
  const { t } = useTranslation()
  return (
    <EditorRow
      titleId={`signatures-${String(account.id)}-title`}
      title={t('signatures.title')}
      open={t('settings.edit')}
      openName={t('signatures.editOf', { account: account.display_name })}
    >
      {() => <Signatures account={account} />}
    </EditorRow>
  )
}

function Signatures({ account }: { account: Account }): ReactElement {
  const { t } = useTranslation()
  const signatures = useQuery({
    queryKey: signaturesKey(account.id),
    queryFn: ({ signal }) => accountSignatures(account.id, signal),
    ...READ_ON_MOUNT,
  })
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('signatures.intro')}</p>
      {signatures.isPending && <p className="text-sm text-muted-foreground">{t('signatures.loading')}</p>}
      {signatures.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mailErrorMessage(t, signatures.error, t('signatures.loadFailed'), ACCOUNT_NOT_FOUND, account)}
        </p>
      )}
      {signatures.data?.map((identity) => <AddressSignatures key={identity.address} account={account.id} identity={identity} />)}
    </div>
  )
}

type Open = { kind: 'new' } | { kind: 'edit' | 'remove'; id: number } | null

function AddressSignatures({ account, identity }: { account: AccountId; identity: IdentitySignatures }): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { address, signatures } = identity
  const titleId = useId()
  const [open, setOpen] = useState<Open>(null)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)

  function show(next: Open): void {
    setOpen(next)
    setNotice(null)
    setFailure(null)
    if (next === null) {
      // The button that opened it may be gone: the one that stays takes the focus.
      requestAnimationFrame(() => addButton.current?.focus())
    }
  }

  async function changed(notify: string): Promise<void> {
    // All of them: a new default takes the place of another.
    await queryClient.invalidateQueries({ queryKey: signaturesKey(account) })
    show(null)
    setNotice(notify)
  }

  async function remove(signature: Signature): Promise<void> {
    setRemoving(true)
    setFailure(null)
    try {
      await removeSignature(account, signature.id)
      await changed(t('signatures.removed'))
    } catch (error) {
      setFailure(signatureErrorMessage(t, error, t('signatures.removeFailed')))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h4 id={titleId} className="text-sm font-medium break-words">
        {address}
      </h4>
      {signatures.length > 0 && (
        <ul className="flex flex-col divide-y rounded-md border">
          {signatures.map((signature) => (
            <li key={signature.id} className="flex flex-col gap-2 p-3">
              {open?.kind === 'edit' && open.id === signature.id ? (
                <SignatureEditor
                  start={signature}
                  save={(change) => changeSignature(account, signature.id, change)}
                  onSaved={() => changed(t('signatures.saved'))}
                  onCancel={() => {
                    show(null)
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium break-words">
                      {signature.name}
                      {signature.default && <span className="font-normal text-muted-foreground"> · {t('signatures.default')}</span>}
                    </p>
                    <p className="truncate text-muted-foreground">{signature.text}</p>
                  </div>
                  {open?.kind === 'remove' && open.id === signature.id ? (
                    <ConfirmRemoval
                      question={t('signatures.removeQuestion', { name: signature.name })}
                      confirmLabel={t('signatures.remove')}
                      cancelLabel={t('signatures.cancel')}
                      pending={removing}
                      onConfirm={() => void remove(signature)}
                      onCancel={() => {
                        show(null)
                      }}
                    />
                  ) : (
                    open === null && (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className={ROW_BUTTON}
                          aria-label={t('signatures.editNamed', { name: signature.name })}
                          onClick={() => {
                            show({ kind: 'edit', id: signature.id })
                          }}
                        >
                          {t('settings.edit')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className={ROW_BUTTON}
                          aria-label={t('signatures.removeNamed', { name: signature.name })}
                          onClick={() => {
                            show({ kind: 'remove', id: signature.id })
                          }}
                        >
                          {t('signatures.remove')}
                        </Button>
                      </>
                    )
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {open?.kind === 'new' ? (
        <SignatureEditor
          // The only one an address has needs no thought for its name, and is meant to be used.
          start={signatures.length === 0 ? { name: t('signatures.firstName'), html: '', default: true } : { name: '', html: '', default: false }}
          save={(change) => addSignature(account, address, change)}
          onSaved={() => changed(t('signatures.saved'))}
          onCancel={() => {
            show(null)
          }}
        />
      ) : (
        open === null && (
          <Button
            ref={addButton}
            type="button"
            variant="outline"
            size="sm"
            className={`self-start ${ROW_BUTTON}`}
            aria-label={t('signatures.addTo', { address })}
            onClick={() => {
              show({ kind: 'new' })
            }}
          >
            {t('signatures.add')}
          </Button>
        )
      )}
      <p role="status" className="text-sm empty:hidden">
        {notice}
      </p>
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </section>
  )
}

function SignatureEditor({
  start,
  save,
  onSaved,
  onCancel,
}: {
  start: SignatureChange
  save: (change: SignatureChange) => Promise<unknown>
  onSaved: () => Promise<void>
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation()
  const bodyLabelId = useId()
  const [name, setName] = useState(start.name)
  const [html, setHtml] = useState(start.html)
  const [isDefault, setIsDefault] = useState(start.default)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  /** Changed since it opened: leaving the settings asks first. */
  const [edited, setEdited] = useState(false)
  useUnsaved(edited)
  /** Shown as it is; writing it again starts from nothing, and replaces it only once saved. */
  const [asIs, setAsIs] = useState(() => !isEditable(start.html, true))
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
      setFailure(t('signatures.nameMissing'))
      return
    }
    setSaving(true)
    setFailure(null)
    try {
      await save({ name: name.trim(), html, default: isDefault })
      await onSaved()
    } catch (error) {
      setFailure(signatureErrorMessage(t, error, t('signatures.saveFailed')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <label className="flex flex-col gap-1 text-sm">
        {t('signatures.name')}
        <Input
          ref={nameInput}
          maxLength={MAX_NAME}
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
          {t('signatures.body')}
        </span>
        {asIs ? (
          <>
            <SignaturePreview html={start.html} />
            <p className="text-sm text-muted-foreground">{t('signatures.asIs')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={`self-start ${ROW_BUTTON}`}
              disabled={saving}
              onClick={() => {
                setAsIs(false)
                setHtml('')
                changed()
              }}
            >
              {t('signatures.writeAgain')}
            </Button>
          </>
        ) : (
          <Suspense fallback={<p className="text-sm text-muted-foreground">{t('signatures.loading')}</p>}>
            <RichEditor
              focusStart={false}
              labelId={bodyLabelId}
              html={isEditable(start.html, true) ? start.html : ''}
              inline={[]}
              locked={saving}
              onChange={(next) => {
                setHtml(next)
                changed()
              }}
              embedImages
              onImages={(files) => {
                if (files.reduce((total, file) => total + file.size, 0) > MAX_IMAGE_KB * 1024) {
                  setFailure(t('signatures.imagesTooLarge', { limit: MAX_IMAGE_KB }))
                  return null
                }
                return files.map(() => '')
              }}
              onFiles={() => {
                setFailure(t('signatures.onlyImages'))
              }}
              placeholder={t('signatures.placeholder')}
            />
          </Suspense>
        )}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          disabled={saving}
          checked={isDefault}
          onChange={(event) => {
            setIsDefault(event.target.checked)
            changed()
          }}
        />
        {t('signatures.useAsDefault')}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
          {t('signatures.save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" className={ROW_BUTTON} disabled={saving} onClick={onCancel}>
          {t('signatures.cancel')}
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

/** A signature the editor cannot hold, as it will arrive. */
function SignaturePreview({ html }: { html: string }): ReactElement {
  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const { frame, stop } = signatureFrame(html, () => undefined)
    holder.current?.replaceChildren(frame)
    return stop
  }, [html])
  return <div ref={holder} role="img" aria-label={signatureWords(html)} className="rounded-md border p-1" />
}
