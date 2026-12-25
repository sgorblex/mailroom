import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { MailCheck } from 'lucide-react'

import { ApiRequestError } from '@/api/http.ts'
import { declineReceipt, sendReceipt, type MessageView } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'

import { useCompose } from './compose-context.ts'
import { addressLabel } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { mailCodeMessage, mailErrorMessage } from './messages.ts'
import { receiptAnswered } from './queries.ts'
import { followSend } from './send-flow.ts'

type AnswerState =
  | { kind: 'idle' }
  | { kind: 'busy'; sending: boolean }
  | { kind: 'done'; sent: boolean }
  | { kind: 'failed'; text: string }

/** Whether a receipt may have gone although the request failed: no answer came, or the server cannot tell. */
function maybeSent(error: unknown): boolean {
  const code = error instanceof ApiRequestError ? error.code : undefined
  return code === undefined || code === 'timeout' || code === 'delivery_unknown'
}

/**
 * Asks whether to send the read receipt a message asks for. One goes only when Send is pressed;
 * either answer is kept, so the message asks once. Nothing is asked on an account that sends no
 * mail.
 */
export function ReceiptRequest({ view }: { view: MessageView }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const { canCompose } = useCompose()
  const unmountSignal = useUnmountSignal()
  const [state, setState] = useState<AnswerState>({ kind: 'idle' })
  const outcome = useRef<HTMLParagraphElement>(null)
  // The button pressed is gone: focus goes to what it did.
  useEffect(() => {
    if (state.kind === 'done') {
      outcome.current?.focus()
    }
  }, [state.kind])

  if (state.kind === 'done') {
    return (
      <p ref={outcome} role="status" tabIndex={-1} className="text-sm text-muted-foreground outline-none">
        {t(state.sent ? 'receipt.sent' : 'receipt.declined')}
      </p>
    )
  }
  const { receipt, from } = view
  if (receipt === null || !canCompose(view.account_id)) {
    return null
  }
  const busy = state.kind === 'busy'
  const elsewhere = receipt.to !== from?.address.toLowerCase()

  async function answer(sending: boolean): Promise<void> {
    if (busy) {
      return
    }
    setState({ kind: 'busy', sending })
    const signal = unmountSignal()
    const fail = (text: string): void => {
      if (!signal.aborted) {
        setState({ kind: 'failed', text })
      }
    }
    try {
      if (sending) {
        // Pressed again after a lost answer, the server answers the send it made.
        const end = await followSend((await sendReceipt(view.ref)).send_id, signal)
        if (end.kind !== 'sent') {
          const reason = end.kind === 'failed' && end.code !== null ? ` ${mailCodeMessage(t, end.code)}` : ''
          fail(end.kind === 'failed' ? `${t('receipt.notSent')}${reason}` : t('receipt.unknown'))
          return
        }
      } else {
        await declineReceipt(view.ref)
      }
    } catch (error) {
      fail(
        sending && maybeSent(error)
          ? t('receipt.unknown')
          : `${t(sending ? 'receipt.notSent' : 'receipt.notDeclined')} ${mailErrorMessage(t, error, '')}`.trim(),
      )
      return
    }
    receiptAnswered(queryClient, view.ref)
    if (!signal.aborted) {
      setState({ kind: 'done', sent: sending })
    }
  }

  return (
    <section aria-label={t('receipt.label')} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div className="flex items-start gap-2">
        <MailCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="break-words">
            {from === null ? t('receipt.asksNobody') : t('receipt.asks', { name: addressLabel(from) })}
          </p>
          <p className="text-xs break-words text-muted-foreground">
            {t(elsewhere ? 'receipt.goesElsewhere' : 'receipt.goes', { to: receipt.to, from: receipt.answers_as })}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" aria-disabled={busy} onClick={() => void answer(true)}>
          {t('receipt.send')}
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-disabled={busy} onClick={() => void answer(false)}>
          {t('receipt.decline')}
        </Button>
      </div>
      {state.kind === 'busy' && state.sending && <p role="status">{t('receipt.sending')}</p>}
      {state.kind === 'failed' && (
        <p role="alert" className="text-destructive">
          {state.text}
        </p>
      )}
    </section>
  )
}
