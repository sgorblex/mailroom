import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/** Whether the message lists show a conversation as one row. */
export function ConversationsForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.conversations : SETTING_DEFAULTS.conversations
  const [grouped, setGrouped] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeConversations(grouped)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('conversations.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="conversations-title"
        title={t('conversations.title')}
        description={
          <>
            <p id="conversations-intro">{t('conversations.intro')}</p>
            <DefaultHint id="conversations-default" value={SETTING_DEFAULTS.conversations ? t('settings.on') : t('settings.off')} />
          </>
        }
        control={
          <>
            <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
              <input
                type="checkbox"
                name="conversations"
                aria-describedby="conversations-intro conversations-default"
                checked={grouped}
                onChange={(event) => {
                  setGrouped(event.target.checked)
                  setOutcome({ kind: 'idle' })
                }}
              />
              {t('conversations.group')}
            </label>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('conversations.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('conversations.saved')} />
      </SettingRow>
    </form>
  )
}
