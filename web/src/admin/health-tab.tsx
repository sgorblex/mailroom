import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'

import { getInstanceHealth, type InstanceHealth } from '@/api/instance-health.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useLoad } from '@/lib/use-load.ts'
import { formatSize } from '@/mail/format.ts'
import { PANEL } from '@/settings/setting-row.tsx'

/** How often it is read again while shown. */
export const REFRESH_MS = 15_000

/** The reasons an account fails that have words of their own, under `admin.health.reasons`. */
const REASONS = new Set(['auth_failed', 'unreachable', 'timeout', 'password_missing', 'secrets_key_missing', 'folders'])

/** A tick every `REFRESH_MS` while the tab is shown, and one as soon as it is shown again. */
function useRefreshTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const next = (): void => {
      if (document.visibilityState === 'visible') {
        setTick((value) => value + 1)
      }
    }
    const timer = window.setInterval(next, REFRESH_MS)
    document.addEventListener('visibilitychange', next)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', next)
    }
  }, [])
  return tick
}

/** `/admin/health`: the worker, its queue, what waits for its time, the failing accounts and the database. */
export function HealthTab(): ReactElement {
  const { t } = useTranslation()
  const tick = useRefreshTick()
  const { state, retry } = useLoad(getInstanceHealth, (error) => apiErrorMessage(error, t('admin.health.loadFailed')), tick)
  if (state.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('admin.health.loading')}
      </p>
    )
  }
  if (state.kind === 'failed') {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert">{state.message}</p>
        <Button variant="outline" size="sm" onClick={retry}>
          {t('auth.retry')}
        </Button>
      </div>
    )
  }
  return <HealthReport health={state.value} />
}

function HealthReport({ health }: { health: InstanceHealth }): ReactElement {
  const { t, i18n } = useTranslation()
  const auth = useAuth()
  const timeZone = (auth.status === 'signed-in' ? auth.user.time_zone : null) ?? undefined
  const when = (iso: string | null): string => (iso === null ? t('admin.health.never') : formatDateTime(i18n.language, iso, timeZone))
  const problems = new Set(health.problems)
  const { worker, queue, sends, snoozes, accounts, database } = health
  const number = new Intl.NumberFormat(i18n.language)

  return (
    <>
      <div className="flex flex-col gap-1">
        <p className={problems.size === 0 ? 'font-medium' : 'font-medium text-warning'}>
          {problems.size === 0 ? t('admin.health.allWell') : t('admin.health.attention', { count: problems.size })}
        </p>
        <p className="text-sm text-muted-foreground">{t('admin.health.checked', { when: when(health.checked_at) })}</p>
      </div>
      <div className={`${PANEL} divide-y`}>
        <Part title={t('admin.health.worker')} attention={problems.has('worker_stopped') ? t('admin.health.workerStopped') : null}>
          <p>
            {!worker.needed && !worker.running
              ? t('admin.health.workerNotNeeded')
              : worker.running
                ? t('admin.health.workerRunning')
                : t('admin.health.workerNotRunning')}
          </p>
          <p>{t('admin.health.lastFinished', { when: when(worker.last_finished_at) })}</p>
        </Part>
        <Part
          title={t('admin.health.queue')}
          attention={[
            problems.has('queue_late') ? t('admin.health.queueLate') : null,
            problems.has('jobs_failed') ? t('admin.health.jobsFailed') : null,
          ]
            .filter((line) => line !== null)
            .join(' ') || null}
        >
          <p>
            {t('admin.health.waiting', { count: queue.waiting, number: number.format(queue.waiting) })}
            {queue.waiting_since !== null && ` ${t('admin.health.waitingSince', { when: when(queue.waiting_since) })}`}
          </p>
          <p>{t('admin.health.running', { count: queue.running, number: number.format(queue.running) })}</p>
          {queue.failed.length === 0 ? (
            <p>{t('admin.health.noneFailed')}</p>
          ) : (
            <>
              <p>{t('admin.health.failedByTask')}</p>
              <ul className="list-disc pl-5">
                {queue.failed.map((each) => (
                  <li key={each.task}>
                    <code>{each.task}</code>: {number.format(each.count)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Part>
        <Part
          title={t('admin.health.timed')}
          attention={problems.has('sends_late') || problems.has('snoozes_late') ? t('admin.health.timedLate') : null}
        >
          <p>{t('admin.health.sends', { count: sends.count, number: number.format(sends.count), late: number.format(sends.late) })}</p>
          <p>{t('admin.health.snoozes', { count: snoozes.count, number: number.format(snoozes.count), late: number.format(snoozes.late) })}</p>
        </Part>
        <Part title={t('admin.health.accounts')} attention={problems.has('accounts_failing') ? t('admin.health.accountsFailing') : null}>
          {accounts.length === 0 ? (
            <p>{t('admin.health.noAccountFailing')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {accounts.map((account, at) => (
                <li key={at}>
                  <span className="font-medium">{account.username}</span>
                  {' · '}
                  {account.name ?? <span className="italic">{t('admin.health.unnamed')}</span>}
                  <span className="block text-muted-foreground">
                    {reason(t, account.reason)} · {t('admin.health.lastSync', { when: when(account.last_synced_at) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Part>
        <Part title={t('admin.health.database')} attention={problems.has('connections_high') ? t('admin.health.connectionsHigh') : null}>
          <p>{t('admin.health.size', { size: formatSize(i18n.language, database.size_bytes) })}</p>
          <p>
            {t('admin.health.connections', {
              used: number.format(database.connections),
              allowed: number.format(database.max_connections),
            })}
          </p>
        </Part>
      </div>
    </>
  )
}

function reason(t: TFunction, code: string): string {
  return REASONS.has(code) ? t(`admin.health.reasons.${code}`) : t('admin.health.reasons.other', { code })
}

/** One part of the report, with what needs attention in it first. */
function Part({ title, attention, children }: { title: string; attention: string | null; children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  return (
    <section aria-label={title} className="flex flex-col gap-1 px-4 py-3 text-sm md:px-5">
      <h2 className="flex items-center gap-2 text-base font-medium">
        {title}
        {attention !== null && (
          <span className="flex items-center gap-1 text-sm font-normal text-warning">
            <TriangleAlert aria-hidden="true" className="size-4" />
            {t('admin.health.needsAttention')}
          </span>
        )}
      </h2>
      {attention !== null && <p className="text-warning">{attention}</p>}
      {children}
    </section>
  )
}
