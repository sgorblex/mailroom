import { useId, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiRequestError } from '@/api/http.ts'
import { answerInvite, type InviteAnswer, type MessageView } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'

import { useCompose } from './compose-context.ts'
import { MAIL_NS } from './i18n.ts'
import { mailCodeMessage, mailErrorMessage } from './messages.ts'
import { followSend } from './send-flow.ts'

const ANSWERS: readonly InviteAnswer[] = ['accepted', 'tentative', 'declined']

type AnswerState =
  | { kind: 'idle' }
  | { kind: 'sending'; answer: InviteAnswer }
  | { kind: 'sent'; answer: InviteAnswer }
  | { kind: 'failed'; text: string }
  | { kind: 'unknown' }

/**
 * The answers to an invitation, each mailed to its organizer from the identity invited
 * (`answersAs`). What was answered is known from the invitation, or from an answer sent while
 * the message is open: the app keeps none.
 */
export function InviteAnswers({ view, answersAs }: { view: MessageView; answersAs: string }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const allowed = useCompose().canCompose(view.account_id)
  const hintId = useId()
  const unmountSignal = useUnmountSignal()
  const [state, setState] = useState<AnswerState>({ kind: 'idle' })
  const [given, setGiven] = useState(view.invite?.answered ?? null)
  // A click whose request was lost may have sent: the same answer again repeats that click.
  const lost = useRef<{ answer: InviteAnswer; id: string } | null>(null)

  async function send(answer: InviteAnswer): Promise<void> {
    if (!allowed || state.kind === 'sending') {
      return
    }
    setState({ kind: 'sending', answer })
    const signal = unmountSignal()
    const id = lost.current?.answer === answer ? lost.current.id : crypto.randomUUID()
    lost.current = null
    try {
      const started = await answerInvite(view.ref, answer, id)
      const end = await followSend(started.send_id, signal)
      if (signal.aborted) {
        return
      }
      switch (end.kind) {
        case 'sent':
          setGiven(answer)
          setState({ kind: 'sent', answer })
          return
        case 'failed':
          setState({ kind: 'failed', text: end.code === null ? '' : mailCodeMessage(t, end.code) })
          return
        default:
          setState({ kind: 'unknown' })
      }
    } catch (error) {
      if (signal.aborted) {
        return
      }
      if (!(error instanceof ApiRequestError) || error.code === undefined) {
        lost.current = { answer, id }
      }
      setState({ kind: 'failed', text: mailErrorMessage(t, error, '') })
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={t('invite.yourAnswer')} className="flex flex-wrap gap-2">
        {ANSWERS.map((answer) => (
          <Button
            key={answer}
            type="button"
            variant={given === answer ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={given === answer}
            aria-disabled={!allowed || state.kind === 'sending'}
            aria-describedby={hintId}
            onClick={() => void send(answer)}
          >
            {t(`invite.answer.${answer}`)}
          </Button>
        ))}
      </div>
      <p id={hintId} className="text-xs break-words text-muted-foreground">
        {allowed ? t('invite.answersAs', { address: answersAs }) : t('compose.offHint')}
      </p>
      {(state.kind === 'sending' || state.kind === 'sent') && (
        <p role="status">{t(state.kind === 'sending' ? 'invite.sending' : `invite.sent.${state.answer}`)}</p>
      )}
      {state.kind === 'failed' && (
        <p role="alert" className="text-destructive">
          {`${t('invite.notSent')} ${state.text}`.trim()}
        </p>
      )}
      {state.kind === 'unknown' && (
        <p role="alert" className="text-destructive">
          {t('invite.unknown')}
        </p>
      )}
    </div>
  )
}
