import { useId, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button.tsx'
import type { SheetClose } from '@/components/ui/back-closes.ts'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { timeZoneChoices, timeZoneLabel, useTimeZone } from '@/lib/time-zone.ts'
import { SELECT } from '@/settings/setting-row.tsx'

import { MAIL_NS } from './i18n.ts'
import { addDays, MAX_AHEAD_DAYS, presets, sendTimeProblem, wallTime, zonedInstant, type PresetKind } from './send-later.ts'

/** Send later: a quick choice, or a day and time of the user's own, in the zone they pick. */
export function SendLaterDialog({ onPick, onCancel }: { onPick: (at: Date) => void; onCancel: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <LaterDialog
      title={t('compose.sendLater')}
      presetLabel={(kind) => t(`compose.later.${kind}`)}
      pickLabel={t('compose.laterSchedule')}
      tooFar={t('compose.laterTooFar')}
      zoneChoice
      onPick={onPick}
      onCancel={onCancel}
    />
  )
}

export interface LaterDialogProps {
  title: string
  /** A quick choice's name. */
  presetLabel: (kind: PresetKind) => string
  /** The button taking the date and time picked. */
  pickLabel: string
  /** Why a time over a year ahead is refused. */
  tooFar: string
  /** Whether the user's own day and time can be another zone's, as the recipient's. */
  zoneChoice?: boolean
  onPick: (at: Date) => void
  onCancel: () => void
}

/**
 * A time to come, up to a year ahead: a quick choice in this device's time zone, or a day and time of
 * the user's own, in it or, with `zoneChoice`, in one they pick. A sheet on a phone.
 */
export function LaterDialog({ title, presetLabel, pickLabel, tooFar, zoneChoice = false, onPick, onCancel }: LaterDialogProps): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const problems = { invalid: t('compose.laterInvalid'), past: t('compose.laterPast'), tooFar }
  const timeZone = useTimeZone()
  const [now] = useState(() => new Date())
  // The zone picked for the user's own day and time; the device's until they pick one.
  const [picked, setPicked] = useState<string | null>(null)
  const zone = picked ?? timeZone
  const choices = useMemo(() => timeZoneChoices(timeZone), [timeZone])
  const today = wallTime(now, zone)
  const [date, setDate] = useState(() => addDays(today.date, 1))
  const [time, setTime] = useState('08:00')
  const [problem, setProblem] = useState<string | null>(null)
  const dateId = useId()
  const timeId = useId()
  const zoneId = useId()
  const problemId = useId()

  // What another zone's time is on this device's clock.
  const theirs = zone === timeZone ? null : zonedInstant(date, time, zone)
  // Not while a year is still being typed.
  const own = theirs !== null && sendTimeProblem(theirs, now) === null ? theirs : null

  function pickOwn(close: SheetClose): void {
    const at = zonedInstant(date, time, zone)
    const wrong = sendTimeProblem(at, new Date())
    if (at === null || wrong !== null) {
      setProblem(problems[wrong ?? 'invalid'])
      return
    }
    close(() => {
      onPick(at)
    })
  }

  return (
    <ResponsiveDialog label={title} onCancel={onCancel}>
      {(close) => (
        <>
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(zone === timeZone ? 'compose.laterZone' : 'compose.laterPresetsZone', { zone: timeZoneLabel(timeZone) })}
          </p>
          <ul className="mt-3 flex flex-col gap-1">
            {presets(now, timeZone).map((preset) => (
              <li key={preset.kind}>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-between"
                  onClick={() => {
                    close(() => {
                      onPick(preset.at)
                    })
                  }}
                >
                  <span>{presetLabel(preset.kind)}</span>
                  <span className="text-muted-foreground">{formatDateTime(i18n.language, preset.at.toISOString(), timeZone)}</span>
                </Button>
              </li>
            ))}
          </ul>
          <fieldset className="mt-3 flex flex-col gap-2 border-t pt-3">
            <legend className="sr-only">{t('compose.laterPick')}</legend>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={dateId} className="text-sm text-muted-foreground">
                  {t('compose.laterDate')}
                </label>
                <Input
                  id={dateId}
                  type="date"
                  min={today.date}
                  max={addDays(today.date, MAX_AHEAD_DAYS)}
                  value={date}
                  aria-describedby={problem === null ? undefined : problemId}
                  onChange={(event) => {
                    setDate(event.target.value)
                    setProblem(null)
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={timeId} className="text-sm text-muted-foreground">
                  {t('compose.laterTime')}
                </label>
                <Input
                  id={timeId}
                  type="time"
                  value={time}
                  aria-describedby={problem === null ? undefined : problemId}
                  onChange={(event) => {
                    setTime(event.target.value)
                    setProblem(null)
                  }}
                />
              </div>
              {zoneChoice && (
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={zoneId} className="text-sm text-muted-foreground">
                    {t('compose.laterZoneChoice')}
                  </label>
                  <select
                    id={zoneId}
                    className={SELECT}
                    value={zone}
                    onChange={(event) => {
                      setPicked(event.target.value)
                      setProblem(null)
                    }}
                  >
                    {choices.map((choice) => (
                      <option key={choice} value={choice}>
                        {timeZoneLabel(choice)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  pickOwn(close)
                }}
              >
                {pickLabel}
              </Button>
            </div>
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
              {own !== null && t('compose.laterOwnTime', { when: formatDateTime(i18n.language, own.toISOString(), timeZone) })}
            </p>
            {problem !== null && (
              <p id={problemId} role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            )}
          </fieldset>
          <div className="mt-4 flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                close()
              }}
            >
              {t('compose.cancel')}
            </Button>
          </div>
        </>
      )}
    </ResponsiveDialog>
  )
}
