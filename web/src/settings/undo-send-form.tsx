import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { UNDO_SEND_SECONDS } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SELECT, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

const CHOICES = [0, 5, 10, 15, 20, UNDO_SEND_SECONDS]

/** How long Send holds a message for an Undo; none sends at once. */
export function UndoSendForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.undo_send_seconds : SETTING_DEFAULTS.undo_send_seconds
  const [seconds, setSeconds] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  const choices = CHOICES.includes(saved) ? CHOICES : [...CHOICES, saved].toSorted((a, b) => a - b)

  const secondsLabel = (choice: number): string => (choice === 0 ? t('undoSend.off') : t('undoSend.seconds', { count: choice }))

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeUndoSend(seconds)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('undoSend.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="undo-send-title"
        title={t('undoSend.title')}
        description={
          <>
            <p id="undo-send-intro">{t('undoSend.intro')}</p>
            <DefaultHint id="undo-send-default" value={secondsLabel(SETTING_DEFAULTS.undo_send_seconds)} />
          </>
        }
        control={
          <>
            <select
              id="undo-send-choice"
              aria-label={t('undoSend.label')}
              className={SELECT}
              value={seconds}
              aria-describedby="undo-send-intro undo-send-default"
              onChange={(event) => {
                setSeconds(Number(event.target.value))
                setOutcome({ kind: 'idle' })
              }}
            >
              {choices.map((choice) => (
                <option key={choice} value={choice}>
                  {secondsLabel(choice)}
                </option>
              ))}
            </select>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('undoSend.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('undoSend.saved')} />
      </SettingRow>
    </form>
  )
}
