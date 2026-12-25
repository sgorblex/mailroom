import type { ReactElement, ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { LucideIcon } from 'lucide-react'

import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'

import { formatSendTime } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { useToday } from './today.ts'

/** One line on a read receipt, sent or come back, and when; `done`: one went, or says it was opened. */
export function ReceiptNote({
  Icon,
  at,
  done,
  children,
  hint,
  ref,
}: {
  Icon: LucideIcon
  at: string | null
  done: boolean
  children: ReactNode
  hint?: string
  ref?: Ref<HTMLDivElement>
}): ReactElement {
  const { i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const today = useToday(timeZone)
  return (
    <div ref={ref} tabIndex={-1} className="flex items-start gap-2 text-sm text-muted-foreground outline-none">
      <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${done ? 'text-success' : ''}`} />
      <div className="flex min-w-0 flex-col">
        <p className="[overflow-wrap:anywhere]">
          {children}
          {at !== null && (
            <>
              {' · '}
              <time dateTime={at} title={formatDateTime(i18n.language, at, timeZone)} className="whitespace-nowrap tabular-nums">
                {formatSendTime(i18n.language, at, timeZone, today)}
              </time>
            </>
          )}
        </p>
        {hint !== undefined && <p className="text-xs">{hint}</p>}
      </div>
    </div>
  )
}
