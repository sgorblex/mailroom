import { useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { accountSignatures, saveSignature, type Account, type IdentitySignature } from '@/api/accounts.ts'
import { Button } from '@/components/ui/button.tsx'
import { ACCOUNT_NOT_FOUND, mailErrorMessage } from '@/mail/messages.ts'
import { READ_ON_MOUNT, signaturesKey } from '@/mail/queries.ts'
import { EditorRow } from '@/settings/setting-row.tsx'
import { useUnsaved } from '@/settings/unsaved.ts'

// TipTap is most of the editor's weight: the settings load without it.
const RichEditor = lazy(() => import('@/mail/rich-editor.tsx').then((module) => ({ default: module.RichEditor })))

/**
 * An account's signatures, a row of its page: one per identity, edited below the row in the
 * composer's rich editor (no images). Messages from the identity start with it, below where the
 * text goes and above a quote.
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
          {mailErrorMessage(t, signatures.error, t('signatures.loadFailed'), ACCOUNT_NOT_FOUND)}
        </p>
      )}
      {signatures.data?.map((signature) => <SignatureEditor key={signature.address} account={account} signature={signature} />)}
    </div>
  )
}

function SignatureEditor({ account, signature }: { account: Account; signature: IdentitySignature }): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const labelId = useId()
  const [html, setHtml] = useState(signature.html)
  const [saving, setSaving] = useState(false)
  /** Changed since it was loaded or saved: leaving the settings asks first. */
  const [edited, setEdited] = useState(false)
  const [outcome, setOutcome] = useState<{ kind: 'saved' } | { kind: 'failed'; message: string } | null>(null)
  useUnsaved(edited)

  async function save(): Promise<void> {
    setSaving(true)
    setOutcome(null)
    try {
      const saved = await saveSignature(account.id, signature.address, html)
      queryClient.setQueryData<IdentitySignature[]>(signaturesKey(account.id), (all) =>
        all?.map((each) => (each.address === saved.address ? saved : each)),
      )
      setOutcome({ kind: 'saved' })
      setEdited(false)
    } catch (error) {
      setOutcome({ kind: 'failed', message: mailErrorMessage(t, error, t('signatures.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm text-muted-foreground">
        {t('signatures.of', { address: signature.address })}
      </span>
      <Suspense fallback={<p className="text-sm text-muted-foreground">{t('signatures.loading')}</p>}>
        <RichEditor
          focusStart={false}
          labelId={labelId}
          html={signature.html}
          inline={[]}
          locked={saving}
          onChange={(changed) => {
            setHtml(changed)
            setEdited(true)
            setOutcome(null)
          }}
          onImages={() => null}
          onFiles={() => undefined}
          placeholder={t('signatures.placeholder')}
        />
      </Suspense>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>
          {t('signatures.save')}
        </Button>
        {outcome?.kind === 'saved' && (
          <span role="status" className="text-sm">
            {t('signatures.saved')}
          </span>
        )}
        {outcome?.kind === 'failed' && (
          <span role="alert" className="text-sm text-destructive">
            {outcome.message}
          </span>
        )}
      </div>
    </div>
  )
}
