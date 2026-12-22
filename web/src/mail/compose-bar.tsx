import { createElement, useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { FileUp, PenLine } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import { Button } from '@/components/ui/button.tsx'
import { titleWithKey, useKeyName } from '@/lib/single-keys.ts'
import { cn } from '@/lib/utils.ts'

import { useComposeAction } from './compose-action.ts'
import { useCompose } from './compose-context.ts'
import { MAIL_NS } from './i18n.ts'
import { useImportDraft } from './import-draft.tsx'
import { ScheduledNotice, SentNotice } from './send-status.tsx'

/**
 * Starts a message on the account shown, or imports one built elsewhere, or goes back to the draft
 * a message is in front of, with the notices of what was sent or scheduled. `starts` narrows the
 * buttons starting one: `none` off the desktop layout, where the Mail header has Compose and Import.
 */
export function ComposeBar({
  accountId,
  starts = 'all',
  className,
}: {
  accountId: AccountId
  starts?: 'all' | 'none'
  className?: string
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const compose = useCompose()
  const { session, shown, backToDraft } = compose
  const hintId = useId()
  const { action, context, reason, run, button } = useComposeAction(accountId)
  const allowed = reason === null
  const open = session !== null
  const importing = useImportDraft(accountId)
  const withCompose = starts === 'all'
  const key = useKeyName()(action.shortcut)

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {!open && starts !== 'none' && (
        <div className="flex flex-wrap gap-2">
          {withCompose && (
            <Button
              ref={button}
              type="button"
              size="sm"
              className="self-start"
              title={titleWithKey(t(action.label(context)), key)}
              aria-keyshortcuts={key}
              aria-disabled={!allowed}
              aria-describedby={allowed ? undefined : hintId}
              onClick={run}
            >
              {createElement(action.icon(context), { 'aria-hidden': true })}
              {t(action.label(context))}
            </Button>
          )}
          {allowed && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={importing.start}
            >
              <FileUp aria-hidden="true" />
              {t('designed.import')}
            </Button>
          )}
        </div>
      )}
      {importing.dialog}
      {open && !shown && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={backToDraft}>
          <PenLine aria-hidden="true" />
          {t('compose.backToDraft')}
        </Button>
      )}
      {reason !== null && !open && withCompose && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {t(reason)}
        </p>
      )}
      <SentNotice />
      <ScheduledNotice />
    </div>
  )
}
