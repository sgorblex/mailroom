import { useMemo, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { browserTimeZone } from '@/lib/time-zone.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SELECT, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/** The zones this browser knows, with UTC and `current` even where its list leaves them out. */
function zoneChoices(current: string): string[] {
  return [...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', current])].sort()
}

/** The zone the user's dates are written in, here and wherever Mailroom writes them. */
export function TimeZoneForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.time_zone : null
  const [zone, setZone] = useState(() => saved ?? browserTimeZone())
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  const choices = useMemo(() => zoneChoices(zone), [zone])

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeTimeZone(zone)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('timeZone.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="time-zone-title"
        title={t('timeZone.title')}
        description={
          <>
            <p id="time-zone-intro">{t('timeZone.intro')}</p>
            <DefaultHint id="time-zone-default" value={t('timeZone.default')} />
          </>
        }
        control={
          <>
            <select
              id="time-zone-choice"
              aria-label={t('timeZone.label')}
              className={SELECT}
              value={zone}
              aria-describedby="time-zone-intro time-zone-default"
              onChange={(event) => {
                setZone(event.target.value)
                setOutcome({ kind: 'idle' })
              }}
            >
              {choices.map((choice) => (
                <option key={choice} value={choice}>
                  {choice.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('timeZone.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('timeZone.saved')} />
      </SettingRow>
    </form>
  )
}
