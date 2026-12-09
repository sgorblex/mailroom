import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { MAX_NOTIFICATION_ACTIONS, NOTIFICATION_ACTIONS, type NotificationAction } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SELECT, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/** A slot's choice: one of the actions, or none. */
type Slot = NotificationAction | ''

const isAction = (value: string): value is NotificationAction => (NOTIFICATION_ACTIONS as readonly string[]).includes(value)

/** `saved` as the slots show it, one per button a notification can offer, empty past the last. */
function slotsOf(saved: readonly string[]): Slot[] {
  const known = saved.filter(isAction).slice(0, MAX_NOTIFICATION_ACTIONS)
  return Array.from({ length: MAX_NOTIFICATION_ACTIONS }, (_, index) => known[index] ?? '')
}

/**
 * The buttons a new-mail notification offers, the same on every device: one select per button,
 * in order, each an action or none; an action chosen in one slot is not offered in another. The
 * browsers that show buttons (Chrome and Edge) show two at most.
 */
export function NotificationButtonsForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.notification_actions : SETTING_DEFAULTS.notification_actions
  const [slots, setSlots] = useState<Slot[]>(() => slotsOf(saved))
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  const actionLabel = (action: NotificationAction): string => t(`notificationButtons.actions.${action}`)

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeNotificationActions(slots.filter((slot): slot is NotificationAction => slot !== ''))
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('notificationButtons.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        level={4}
        titleId="notification-buttons-title"
        title={t('notificationButtons.title')}
        description={
          <>
            <p id="notification-buttons-intro">{t('notificationButtons.intro')}</p>
            <DefaultHint id="notification-buttons-default" value={SETTING_DEFAULTS.notification_actions.map(actionLabel).join(', ')} />
          </>
        }
        control={
          <>
            {slots.map((slot, index) => (
              <select
                // The slots are fixed in number and order: the index is the slot.
                key={index}
                aria-label={t('notificationButtons.slot', { number: index + 1 })}
                className={SELECT}
                value={slot}
                aria-describedby="notification-buttons-intro notification-buttons-default"
                onChange={(event) => {
                  const value = event.target.value
                  setSlots(slots.map((each, at) => (at === index ? (isAction(value) ? value : '') : each)))
                  setOutcome({ kind: 'idle' })
                }}
              >
                <option value="">{t('notificationButtons.none')}</option>
                {NOTIFICATION_ACTIONS.filter((action) => action === slot || !slots.includes(action)).map((action) => (
                  <option key={action} value={action}>
                    {actionLabel(action)}
                  </option>
                ))}
              </select>
            ))}
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('notificationButtons.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('notificationButtons.saved')} />
      </SettingRow>
    </form>
  )
}
