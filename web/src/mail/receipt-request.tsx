import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { MailCheck, MailQuestionMark, MailX } from 'lucide-react'

import { ApiRequestError } from '@/api/http.ts'
import { declineReceipt, sendReceipt, type MessageView } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'

import { useCompose } from './compose-context.ts'
import { addressLabel } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { mailCodeMessage, mailErrorMessage } from './messages.ts'
import { receiptAnswered } from './queries.ts'
import { ReceiptNote } from './receipt-note.tsx'
import { followSend } from './send-flow.ts'

type AnswerState =
  | { kind: 'idle' }
  | { kind: 'busy'; sending: boolean }
  | { kind: 'done' }
  | { kind: 'failed'; text: string }

/** Whether a receipt may have gone although the request failed: no answer came, or the server cannot tell. */
function maybeSent(error: unknown): boolean {
  const code = error instanceof ApiRequestError ? error.code : undefined
  return code === undefined || code === 'timeout' || code === 'delivery_unknown'
}

/**
 * Asks whether to send the read receipt a message asks for, then says what the user answered, for as
 * long as the message is there. One goes only when Send is pressed. Nothing is asked in Junk, nor on
 * an account that sends no mail.
 */
export function ReceiptRequest({ view, junk }: { view: MessageView; junk: boolean }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const { canCompose } = useCompose()
  const unmountSignal = useUnmountSignal()
  const [state, setState] = useState<AnswerState>({ kind: 'idle' })
  const outcome = useRef<HTMLDivElement>(null)
  const { receipt, from } = view
  // The button pressed is gone: focus goes to what it did, once the message's cached read says so.
  const told = state.kind === 'done' && receipt !== null && receipt.answer !== null
  useEffect(() => {
    if (told) {
      outcome.current?.focus()
    }
  }, [told])

  if (receipt === null) {
    return null
  }
  if (receipt.answer !== null) {
    const sent = receipt.answer === 'sent'
    return (
      <ReceiptNote ref={outcome} Icon={sent ? MailCheck : MailX} at={receipt.answered_at} done={sent}>
        {t(`receipt.answered.${receipt.answer}`, { to: receipt.to })}
      </ReceiptNote>
    )
  }
  if (junk || !canCompose(view.account_id)) {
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
    let answered: 'sent' | 'declined' | 'unknown' = 'sent'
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
        answered = await declineReceipt(view.ref)
      }
    } catch (error) {
      fail(
        sending && maybeSent(error)
          ? t('receipt.unknown')
          : `${t(sending ? 'receipt.notSent' : 'receipt.notDeclined')} ${mailErrorMessage(t, error, '')}`.trim(),
      )
      return
    }
    receiptAnswered(queryClient, view.ref, answered)
    if (!signal.aborted) {
      setState({ kind: 'done' })
    }
  }

  return (
    <section aria-label={t('receipt.label')} className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
          <MailQuestionMark aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="font-medium [overflow-wrap:anywhere]">
              {from === null ? t('receipt.asksNobody') : t('receipt.asks', { name: addressLabel(from) })}
            </p>
            <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">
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
      </div>
      {state.kind === 'busy' && state.sending && (
        <p role="status" className="text-muted-foreground">
          {t('receipt.sending')}
        </p>
      )}
      {state.kind === 'failed' && (
        <p role="alert" className="text-destructive">
          {state.text}
        </p>
      )}
    </section>
  )
}
