import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { listAccounts, type Account, type AccountId } from '@/api/accounts.ts'
import { readNotificationFolders, type AccountNotifications, type LiveEvent } from '@/api/mail.ts'
import { pushHere } from '@/push/push.ts'
import { accountIcon } from '@/sw/account-icon.ts'
import { withAccount, withPreview } from '@/sw/notifications.ts'

import { useLiveEvents, type Viewing } from './live-context.ts'
import { mayNotify, notifies, showNotification } from './notification-choice.ts'
import { ACCOUNTS_KEY, NOTIFICATIONS_KEY } from './queries.ts'
import { useFocusedViewing } from './viewing-channel.ts'

/** How long the folder choice and accounts read for a notification are used before they are read again. */
const CHOICE_STALE_MS = 60_000

/** The mail screen's page of `folder`, with `message` open. */
function pageOf(account: number, folder: string, message?: string): string {
  const query = new URLSearchParams({ account: String(account), folder, ...(message === undefined ? {} : { message }) })
  return `/mail?${query.toString()}`
}

/**
 * New mail in a folder the user chose, as desktop notifications while this tab is open and
 * allowed to show them: one per message the event names (the newest 3), their sender, subject
 * and preview only, and "N new messages" when there were more; none for the folder the focused
 * tab shows, this one or another (`useFocusedViewing`), and none while pushes reach this browser
 * (`pushHere`), whose service worker shows them; a user of several accounts sees the account's
 * name before the title, and its icon (`accountIcon`); where this browser's device hides content, they
 * say only that mail came. Shown through the service worker where there is
 * one (whose click opens the page), else as the page's own.
 * Clicking one focuses the tab and opens the message (the folder, for the summary).
 */
export function DesktopNotifications({ viewing }: { viewing: Viewing | null }): ReactElement | null {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const seen = useFocusedViewing(viewing)

  /** The account to name: none to a user of a single one, nor while the accounts cannot be read. */
  async function accountToName(id: AccountId): Promise<Account | undefined> {
    try {
      const accounts = await queryClient.query({ queryKey: ACCOUNTS_KEY, queryFn: ({ signal }) => listAccounts(signal), staleTime: CHOICE_STALE_MS })
      return accounts.length < 2 ? undefined : accounts.find((each) => each.id === id)
    } catch {
      return undefined
    }
  }

  async function notify(event: Extract<LiveEvent, { type: 'new_mail' }>): Promise<void> {
    if (!mayNotify()) {
      return
    }
    const push = await pushHere()
    if (push.active || (await seen(event.account, event.folder))) {
      return
    }
    let chosen: AccountNotifications[]
    try {
      chosen = await queryClient.query({
        queryKey: NOTIFICATIONS_KEY,
        queryFn: ({ signal }) => readNotificationFolders(signal),
        staleTime: CHOICE_STALE_MS,
      })
    } catch {
      return
    }
    if (!notifies(chosen, event.account, event.folder)) {
      return
    }
    const account = push.hideContent ? undefined : await accountToName(event.account)
    const name = account?.display_name ?? null
    const icon = account === undefined ? null : await accountIcon(account.display_name, account.colour)
    const show = async (title: string, options: NotificationOptions, message?: string): Promise<boolean> => {
      const notification = await showNotification(title, {
        ...options,
        ...(icon === null ? {} : { icon }),
        data: { url: pageOf(event.account, event.folder, message) },
      })
      if (notification !== null && notification !== 'worker') {
        notification.addEventListener('click', (click) => {
          click.preventDefault()
          window.focus()
          notification.close()
          void navigate({ to: '/mail', search: { account: event.account, folder: event.folder, message } })
        })
      }
      return notification !== null
    }
    for (const message of event.messages) {
      // The tag keeps another open tab, or a push, from showing the same message twice.
      const shown = push.hideContent
        ? await show(t('desktopNotifications.hidden'), { tag: `mailroom:${message.ref}` }, message.ref)
        : await show(
            withAccount(message.sender === '' ? t('desktopNotifications.unknownSender') : message.sender, name),
            {
              body: withPreview(message.subject === '' ? t('desktopNotifications.noSubject') : message.subject, message.preview),
              tag: `mailroom:${message.ref}`,
            },
            message.ref,
          )
      if (!shown) {
        return
      }
    }
    if (event.count > event.messages.length) {
      const summary = push.hideContent ? t('desktopNotifications.hiddenMany') : withAccount(t('desktopNotifications.summary', { count: event.count }), name)
      await show(summary, { tag: `mailroom:${String(event.account)}:${event.folder}` })
    }
  }

  useLiveEvents((event) => {
    if (event.type === 'new_mail') {
      void notify(event)
    }
  })
  return null
}
