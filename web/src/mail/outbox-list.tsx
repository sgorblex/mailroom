import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Send } from 'lucide-react'

import { useAccountName } from '@/accounts/accounts-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { useConnection } from '@/lib/connection.ts'

import { useCompose } from './compose-context.ts'
import { addressLabel } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { mailCodeMessage } from './messages.ts'
import { removeOutbox, useOutbox, useOutboxSending, type OutboxEntry } from './outbox.ts'
import { subjectOf } from './outbox-sender.ts'

/** The sidebar's Outbox entry, while it holds anything: how many messages wait, and the list of them. */
export function OutboxButton(): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const entries = useOutbox()
  const [open, setOpen] = useState(false)
  if (entries.length === 0 && !open) {
    return null
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-between px-2 font-normal"
        onClick={() => {
          setOpen(true)
        }}
      >
        <span className="flex items-center gap-2">
          <Send aria-hidden="true" />
          {t('outbox.title')}
        </span>
        <span className="text-xs text-muted-foreground">
          <span aria-hidden="true">{entries.length}</span>
          <span className="sr-only">{t('outbox.count', { count: entries.length })}</span>
        </span>
      </Button>
      {open && (
        <OutboxDialog
          entries={entries}
          onClose={() => {
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function OutboxDialog({ entries, onClose }: { entries: OutboxEntry[]; onClose: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { start } = useCompose()
  const [notice, setNotice] = useState<string | null>(null)
  return (
    <Dialog label={t('outbox.title')} size="lg" onCancel={onClose}>
      <h2 className="text-base font-semibold">{t('outbox.title')}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('outbox.about')}</p>
      <div className="mt-3 max-h-[60vh] overflow-y-auto">
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('outbox.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {entries.map((entry) => (
              <OutboxRow
                key={entry.composeId}
                entry={entry}
                onEdit={() => {
                  onClose()
                  start({ kind: 'outbox', composeId: entry.composeId })
                }}
                onDeleted={() => {
                  setNotice(t('outbox.deleted'))
                }}
              />
            ))}
          </ul>
        )}
      </div>
      <div role="status" className="mt-2 text-sm empty:hidden">
        {notice}
      </div>
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {t('outbox.close')}
        </Button>
      </div>
    </Dialog>
  )
}

function OutboxRow({ entry, onEdit, onDeleted }: { entry: OutboxEntry; onEdit: () => void; onDeleted: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  const online = useConnection() === 'online'
  // Neither edited nor deleted while it goes: either would race the send.
  const sending = useOutboxSending() === entry.composeId
  const [confirming, setConfirming] = useState(false)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const askButton = useRef<HTMLButtonElement>(null)
  const asked = useRef(false)
  useEffect(() => {
    if (confirming) {
      asked.current = true
      deleteButton.current?.focus()
    } else if (asked.current) {
      askButton.current?.focus()
    }
  }, [confirming])
  const subject = subjectOf(t, entry)
  const { to, cc, bcc } = entry.form
  const recipients = [...to, ...cc, ...bcc].map(addressLabel).join(', ')
  let state: string
  if (entry.refused !== null) {
    state = t('outbox.notSent', { reason: mailCodeMessage(t, entry.refused) })
  } else if (sending) {
    state = t('outbox.sending')
  } else {
    state = online ? t('outbox.due') : t('outbox.waiting')
  }
  return (
    <li className="flex flex-col gap-1 py-2 text-sm">
      <span className="font-medium break-words">{subject}</span>
      <span className="break-words text-muted-foreground">
        {t('outbox.to', { recipients, account: accountName(entry.form.account) })}
      </span>
      <span className={entry.refused === null ? 'text-muted-foreground' : 'text-destructive'}>{state}</span>
      {confirming && !sending ? (
        <div role="group" aria-label={t('outbox.deleteLabel', { subject })} className="flex flex-wrap items-center gap-2">
          <span>{entry.ref === null ? t('outbox.deleteAsk') : t('outbox.deleteAskDraft')}</span>
          <Button
            ref={deleteButton}
            type="button"
            variant="destructive"
            size="xs"
            onClick={() => {
              void removeOutbox(entry.composeId).then(onDeleted)
            }}
          >
            {t('outbox.delete')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setConfirming(false)
            }}
          >
            {t('outbox.keep')}
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={sending}
            aria-label={t('outbox.editLabel', { subject })}
            onClick={onEdit}
          >
            {t('outbox.edit')}
          </Button>
          <Button
            ref={askButton}
            type="button"
            variant="ghost"
            size="xs"
            disabled={sending}
            aria-label={t('outbox.deleteLabel', { subject })}
            onClick={() => {
              setConfirming(true)
            }}
          >
            {t('outbox.delete')}
          </Button>
        </div>
      )}
    </li>
  )
}
