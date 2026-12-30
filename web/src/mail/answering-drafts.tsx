import { useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { CircleAlert, Clock, PenLine } from 'lucide-react'

import type { AnsweringDraft, MessageItem } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'

import { useCompose } from './compose-context.ts'
import { addressLabel, formatListDate, formatSendTime } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { useToday } from './today.ts'

/**
 * The drafts begun in answer to the message shown, each to go on with in the composer. In a
 * conversation (`messages`), those that answer another message of it say which.
 */
export function AnsweringDrafts({
  drafts,
  messageId,
  messages = [],
}: {
  drafts: readonly AnsweringDraft[]
  messageId: string | null
  messages?: readonly MessageItem[]
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  if (drafts.length === 0) {
    return null
  }
  return (
    <section aria-label={t('answering.label')}>
      <ul className="flex flex-col divide-y rounded-lg border bg-muted/30 text-sm">
        {drafts.map((draft) => (
          <DraftRow
            key={draft.ref}
            draft={draft}
            answered={draft.answers === messageId ? undefined : messages.find((message) => message.message_id === draft.answers)}
          />
        ))}
      </ul>
    </section>
  )
}

function DraftRow({ draft, answered }: { draft: AnsweringDraft; answered: MessageItem | undefined }): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const today = useToday(timeZone)
  const navigate = useNavigate()
  const { backToDraft, canCompose, editing, start } = useCompose()
  const textId = useId()
  // The one open in the composer, behind this message.
  const open = editing !== null && draft.message_id?.startsWith(`<${editing}@`) === true

  function goOn(): void {
    if (open) {
      backToDraft()
    } else if (canCompose(draft.account_id)) {
      start({ kind: 'draft', ref: draft.ref })
    } else {
      // An account that sends nothing has no composer: its drafts are read as any message.
      void navigate({ to: '/mail', search: (previous) => ({ ...previous, message: draft.ref, thread: undefined }) })
    }
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <PenLine aria-hidden="true" className="size-4 shrink-0 text-primary" />
      <div id={textId} className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium text-primary">{t('answering.draft')}</span>
          <time
            dateTime={draft.saved_at}
            title={formatDateTime(i18n.language, draft.saved_at, timeZone)}
            className="text-xs text-muted-foreground tabular-nums"
          >
            {formatSendTime(i18n.language, draft.saved_at, timeZone, today)}
          </time>
          {draft.scheduled !== null &&
            (draft.scheduled.failed ? (
              <span className="flex items-center gap-0.5 text-xs text-destructive">
                <CircleAlert aria-hidden="true" className="size-3.5" />
                {t('list.scheduledFailed')}
              </span>
            ) : (
              <span className="flex items-center gap-0.5 text-xs text-primary tabular-nums">
                <Clock aria-hidden="true" className="size-3.5" />
                {t('list.scheduled', { when: formatSendTime(i18n.language, draft.scheduled.send_at, timeZone, today) })}
              </span>
            ))}
        </p>
        {answered !== undefined && (
          <p className="truncate text-xs text-muted-foreground">
            {t('answering.answers', {
              name: addressLabel(answered.from),
              when: formatListDate(i18n.language, answered.date, timeZone, today),
            })}
          </p>
        )}
        {draft.preview !== '' && <p className="line-clamp-1 text-muted-foreground [overflow-wrap:anywhere]">{draft.preview}</p>}
      </div>
      <Button type="button" variant="outline" size="sm" aria-describedby={textId} onClick={goOn}>
        {t(open ? 'compose.backToDraft' : 'answering.continue')}
      </Button>
    </li>
  )
}
