import { createElement, useEffect, useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronUp } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { useTimeZone } from '@/lib/time-zone.ts'
import { cn } from '@/lib/utils.ts'

import { useAnsweringDrafts } from './answering.ts'
import { isConversation } from './conversations.ts'
import { useLiveEvents } from './live-context.ts'
import { refreshLive } from './live-refresh.ts'
import { addressLabel, formatListDate } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { MessageView } from './message-view.tsx'
import { mailErrorMessage } from './messages.ts'
import { threadKey, threadQuery } from './queries.ts'
import { useReadingPane } from './reading-pane.ts'
import { useToday } from './today.ts'
import { useTriage, type Target } from './triage-context.ts'

function conversationRow(rows: Target[], ref: string): Target | undefined {
  return rows.find((each) => each.ref === ref && isConversation(each))
}

/**
 * A conversation opened from its row (`threadRef`, its latest message): its messages, read live,
 * oldest first, each to read in turn, above the one being read (`messageRef`). `leaving` as for
 * `MessageView`.
 */
export function ConversationView({
  threadRef,
  messageRef,
  leaving = false,
}: {
  threadRef: string
  messageRef: string
  leaving?: boolean
}): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const today = useToday(timeZone)
  const { visibleRows, subscribeVisible } = useTriage()
  const queryClient = useQueryClient()
  const thread = useQuery(threadQuery(threadRef))
  // Its messages listed, until hidden; off the desktop layout hidden until asked for, leaving the
  // room to the message.
  const { layout } = useReadingPane()
  const [listShown, setListShown] = useState(layout === 'desktop')
  const listId = useId()
  // The list's row, which the message stands for while it is the one read: found once the list
  // shows it, which a link followed into the screen may load after this view.
  const [row, setRow] = useState<Target | undefined>(() => conversationRow(visibleRows(), threadRef))
  useEffect(
    () =>
      subscribeVisible((rows) => {
        const found = conversationRow(rows, threadRef)
        if (found !== undefined) {
          setRow((current) => current ?? found)
        }
      }),
    [subscribeVisible, threadRef],
  )
  const messages = thread.status === 'success' ? thread.data.messages.toReversed() : []
  const drafts = useAnsweringDrafts(messages.map((message) => message.message_id))
  // A change to one of its accounts' folders may have brought a reply, or moved a message.
  useLiveEvents((event) => {
    if (event.type !== 'sync' && event.type !== 'suggestion' && messages.some((message) => message.account_id === event.account)) {
      refreshLive(queryClient, threadKey(threadRef))
    }
  })

  return (
    <div className="flex flex-1 flex-col gap-4">
      <nav aria-label={t('conversation.label')} className="flex flex-col gap-2">
        {thread.status === 'pending' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('conversation.loading')}
          </p>
        )}
        {thread.status === 'error' && (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-sm">
              {mailErrorMessage(t, thread.error, t('conversation.loadFailed'))}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void thread.refetch()
              }}
            >
              {t('auth.retry')}
            </Button>
          </div>
        )}
        {thread.status === 'success' && (
          <>
            <button
              type="button"
              aria-expanded={listShown}
              aria-controls={listId}
              className="flex items-center gap-1 self-start rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-8"
              onClick={() => {
                setListShown(!listShown)
              }}
            >
              {t('conversation.count', { count: messages.length })}
              {createElement(listShown ? ChevronUp : ChevronDown, { 'aria-hidden': true, className: 'size-4' })}
            </button>
            <ol id={listId} hidden={!listShown} className="flex flex-col divide-y rounded-lg border">
              {messages.map((message) => {
                const sender = addressLabel(message.from)
                const current = message.ref === messageRef
                return (
                  <li key={message.ref}>
                    <Link
                      to="/mail"
                      search={(previous) => ({ ...previous, message: message.ref })}
                      aria-current={current ? 'true' : undefined}
                      className={cn('flex min-w-0 flex-col gap-0.5 px-3 py-2 text-sm hover:bg-accent', current && 'bg-accent')}
                    >
                      <span className="flex items-baseline gap-2">
                        <span className={cn('min-w-0 flex-1 truncate', !message.flags.seen && 'font-semibold')}>
                          {!message.flags.seen && <span className="sr-only">{`${t('list.unread')}: `}</span>}
                          {sender === '' ? t('message.noSender') : sender}
                        </span>
                        {/* A draft Gmail's own web wrote may not carry the flag. */}
                        {(message.flags.draft || drafts.some((draft) => draft.ref === message.ref)) && (
                          <span className="shrink-0 text-xs font-medium text-primary">{t('compose.draft')}</span>
                        )}
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {formatListDate(i18n.language, message.date, timeZone, today)}
                        </span>
                      </span>
                      {message.preview !== '' && <span className="line-clamp-1 text-muted-foreground">{message.preview}</span>}
                    </Link>
                  </li>
                )
              })}
            </ol>
          </>
        )}
      </nav>
      <MessageView key={messageRef} messageRef={messageRef} conversation={row} within={{ drafts, messages }} leaving={leaving} />
    </div>
  )
}
