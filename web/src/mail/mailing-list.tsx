import { useId, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Link } from '@tanstack/react-router'
import { ExternalLink, List } from 'lucide-react'

import { ApiRequestError } from '@/api/http.ts'
import { unsubscribe, type MessageView, type Unsubscribed } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { buttonVariants } from '@/components/ui/button-variants.ts'
import { Dialog } from '@/components/ui/dialog.tsx'

import { useCompose } from './compose-context.ts'
import { useFiltersOffered } from './filter-draft.ts'
import { MAIL_NS } from './i18n.ts'
import { httpsUrl, listName, type UnsubscribeWay } from './list-unsubscribe.ts'
import { mailErrorMessage } from './messages.ts'

/** The server's refusals of a one-click unsubscribe, with their wording key. */
const REFUSALS: Record<string, string> = {
  unsubscribe_unavailable: 'mailingList.unavailable',
  unsubscribe_repeated: 'mailingList.repeated',
  unsubscribe_not_https: 'mailingList.notHttps',
  unsubscribe_unverified: 'mailingList.unverified',
  unsubscribe_not_signed: 'mailingList.notSigned',
}

/**
 * The list a message came from, as a header row: its name (plain text) and its archive when that
 * is `https:`. Unsubscribe is the message's quick action (`UnsubscribeDialog`).
 */
export function MailingListRow({ view }: { view: MessageView }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const list = view.headers.mailing_list
  if (list === null) {
    return null
  }
  const name = listName(list) ?? t('mailingList.unnamed')
  const archive = httpsUrl(list.archive)
  return (
    <>
      <dt className="text-muted-foreground">{t('mailingList.label')}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted px-1.5 py-0.5 text-xs break-all">
          <List aria-hidden="true" className="size-3 shrink-0" />
          {name}
        </span>
        {archive !== null && (
          <a href={archive.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline">
            {t('mailingList.archive')}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </dd>
    </>
  )
}

type DialogState =
  | { kind: 'asking' }
  | { kind: 'sending' }
  | { kind: 'done'; answer: Unsubscribed }
  | { kind: 'failed'; message: string }

function answerText(t: TFunction, answer: Unsubscribed, host: string): string {
  switch (answer.outcome) {
    case 'ok':
      return t('mailingList.ok', { host })
    case 'rejected':
      return t('mailingList.rejected', { host, status: answer.status ?? '' })
    case 'refused':
      return t('mailingList.refused', { host })
    case 'failed':
      return t('mailingList.failed', { host })
  }
}

function failureText(t: TFunction, error: unknown): string {
  const key = error instanceof ApiRequestError && error.code !== undefined ? REFUSALS[error.code] : undefined
  return key === undefined ? mailErrorMessage(t, error, t('mailingList.requestFailed')) : t(key)
}

/**
 * Leaving the list `view` came from, the `way` it allows, asked before anything goes: one click
 * (RFC 8058) sends the one request, then says how the list answered; by mail opens the composer on
 * the unsubscribe message, which the user sends; on the list's site opens it in a new tab. Filter
 * instead, where the instance runs filters, drafts a filter from the message.
 */
export function UnsubscribeDialog({
  view,
  way,
  onClose,
}: {
  view: MessageView
  way: UnsubscribeWay
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const compose = useCompose()
  const filters = useFiltersOffered()
  const hintId = useId()
  const [state, setState] = useState<DialogState>({ kind: 'asking' })
  const list = view.headers.mailing_list
  const name = (list === null ? null : listName(list)) ?? t('mailingList.unnamed')
  const title = t('mailingList.confirmTitle', { name })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (state.kind !== 'asking') {
      return
    }
    if (way.kind === 'mail') {
      if (way.allowed) {
        onClose()
        compose.start({ kind: 'unsubscribe', account: view.account_id, ref: view.ref })
      }
      return
    }
    if (way.kind !== 'oneClick') {
      return
    }
    setState({ kind: 'sending' })
    try {
      setState({ kind: 'done', answer: await unsubscribe(view.ref) })
    } catch (error) {
      setState({ kind: 'failed', message: failureText(t, error) })
    }
  }

  function cancel(): void {
    if (state.kind !== 'sending') {
      onClose()
    }
  }

  const asking = state.kind === 'asking' || state.kind === 'sending'
  const question =
    way.kind === 'oneClick'
      ? t('mailingList.confirmQuestion', { host: way.host })
      : way.kind === 'mail'
        ? t('mailingList.mailQuestion')
        : t('mailingList.linkQuestion', { host: way.host })
  return (
    <Dialog label={title} onCancel={cancel}>
      <form noValidate onSubmit={(event) => void submit(event)} className="flex w-96 max-w-full flex-col gap-3">
        <h2 className="text-base font-medium break-words">{title}</h2>
        {asking && <p className="text-sm">{question}</p>}
        {way.kind === 'mail' && !way.allowed && (
          <p id={hintId} className="text-sm text-muted-foreground">
            {t('compose.offHint')}
          </p>
        )}
        {state.kind === 'sending' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('mailingList.sending')}
          </p>
        )}
        {state.kind === 'done' && (
          <p role={state.answer.outcome === 'ok' ? 'status' : 'alert'} className="text-sm">
            {way.kind === 'oneClick' && answerText(t, state.answer, way.host)}
          </p>
        )}
        {state.kind === 'failed' && (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {asking && filters && (
            <Link
              to="/filters/new"
              search={{ account: view.account_id, message: view.ref }}
              className="mr-auto text-sm underline"
              onClick={onClose}
            >
              {t('mailingList.filterInstead')}
            </Link>
          )}
          {asking ? (
            <>
              <Button type="button" variant="outline" size="sm" aria-disabled={state.kind === 'sending'} onClick={cancel}>
                {t('mailingList.cancel')}
              </Button>
              {way.kind === 'link' ? (
                <a
                  href={way.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ size: 'sm' })}
                  onClick={onClose}
                >
                  {t('mailingList.unsubscribeOnSite')}
                  <ExternalLink aria-hidden="true" />
                </a>
              ) : (
                <Button
                  type="submit"
                  size="sm"
                  aria-disabled={state.kind === 'sending' || (way.kind === 'mail' && !way.allowed)}
                  aria-describedby={way.kind === 'mail' && !way.allowed ? hintId : undefined}
                >
                  {t(way.kind === 'mail' ? 'mailingList.unsubscribeByMail' : 'mailingList.unsubscribe')}
                </Button>
              )}
            </>
          ) : (
            <Button type="button" size="sm" onClick={onClose}>
              {t('mailingList.close')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
