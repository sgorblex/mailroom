import { useMemo, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { timeZoneChoices, timeZoneLabel, useTimeZone } from '@/lib/time-zone.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SELECT, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * The user's home zone, that of what runs without them. The app itself uses the device's: where that
 * is another one, it can be made the home zone.
 */
export function TimeZoneForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.time_zone : null
  const here = useTimeZone()
  const [zone, setZone] = useState(() => saved ?? here)
  const picker = useRef<HTMLSelectElement>(null)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  const choices = useMemo(() => timeZoneChoices(zone), [zone])

  async function save(zone: string): Promise<void> {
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
    <form
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        const { submitter } = event.nativeEvent
        if (submitter instanceof HTMLButtonElement && submitter.value !== '') {
          // The device's zone: its button goes once it is saved, and with it the focus.
          setZone(submitter.value)
          picker.current?.focus()
          void save(submitter.value)
        } else {
          void save(zone)
        }
      }}
    >
      <SettingRow
        titleId="time-zone-title"
        title={t('timeZone.title')}
        description={
          <>
            <p id="time-zone-intro">{t('timeZone.intro')}</p>
            <DefaultHint id="time-zone-default" value={t('timeZone.default')} />
            {saved !== null && saved !== here && (
              <p className="mt-1">
                {t('timeZone.elsewhere', { zone: timeZoneLabel(here) })}{' '}
                <button
                  type="submit"
                  value={here}
                  className="underline underline-offset-4"
                  disabled={saving}
                >
                  {t('timeZone.useHere', { zone: timeZoneLabel(here) })}
                </button>
              </p>
            )}
          </>
        }
        control={
          <>
            <select
              ref={picker}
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
                  {timeZoneLabel(choice)}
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
