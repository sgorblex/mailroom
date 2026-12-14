import { useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { forgetLearning } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { useSuggestionsChanged } from '@/filters/queries.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SettingRow, SettingRows } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * What filter suggestions learn from: the user's own triage (on by default), their agents' actions
 * (off); and *Forget what was learned*, which deletes it and the open suggestions.
 */
export function LearningForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const suggestionsChanged = useSuggestionsChanged()
  const user = auth.status === 'signed-in' ? auth.user : null
  const [triage, setTriage] = useState(user?.learn_from_triage ?? SETTING_DEFAULTS.learn_from_triage)
  const [agents, setAgents] = useState(user?.learn_from_agents ?? SETTING_DEFAULTS.learn_from_agents)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  const [confirming, setConfirming] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const [forgot, setForgot] = useState<Outcome>({ kind: 'idle' })
  const forgetButton = useRef<HTMLButtonElement>(null)

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeLearning({ learn_from_triage: triage, learn_from_agents: agents })
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('learning.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  async function forget(): Promise<void> {
    setForgetting(true)
    try {
      await forgetLearning()
      // The open suggestions go with what they were learned from.
      suggestionsChanged()
      setForgot({ kind: 'saved' })
      setConfirming(false)
      requestAnimationFrame(() => forgetButton.current?.focus())
    } catch (failure) {
      setForgot({ kind: 'failed', message: apiErrorMessage(failure, t('learning.forgetFailed')) })
    } finally {
      setForgetting(false)
    }
  }

  return (
    <SettingRows>
      <form onSubmit={(event) => void submit(event)}>
        <SettingRow
          titleId="learning-title"
          title={t('learning.title')}
          description={
            <>
              <p id="learning-intro">{t('learning.intro')}</p>
              <DefaultHint id="learning-default" value={t('learning.defaults')} />
            </>
          }
          control={
            <>
              <div className="flex flex-col">
                <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    name="learn_from_triage"
                    aria-describedby="learning-intro learning-default"
                    checked={triage}
                    onChange={(event) => {
                      setTriage(event.target.checked)
                      setOutcome({ kind: 'idle' })
                    }}
                  />
                  {t('learning.triage')}
                </label>
                <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    name="learn_from_agents"
                    aria-describedby="learning-default"
                    checked={agents}
                    onChange={(event) => {
                      setAgents(event.target.checked)
                      setOutcome({ kind: 'idle' })
                    }}
                  />
                  {t('learning.agents')}
                </label>
              </div>
              <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
                {t('learning.save')}
              </Button>
            </>
          }
        >
          <SaveOutcome outcome={outcome} saved={t('learning.saved')} />
        </SettingRow>
      </form>
      <SettingRow
        titleId="learning-forget-title"
        level={4}
        title={t('learning.forgetTitle')}
        description={<p>{t('learning.forgetIntro')}</p>}
        control={
          !confirming && (
            <Button
              ref={forgetButton}
              variant="outline"
              size="sm"
              className={ROW_BUTTON}
              onClick={() => {
                setConfirming(true)
                setForgot({ kind: 'idle' })
              }}
            >
              {t('learning.forget')}
            </Button>
          )
        }
      >
        {confirming && (
          <ConfirmRemoval
            question={t('learning.forgetQuestion')}
            confirmLabel={t('learning.forgetConfirm')}
            cancelLabel={t('learning.cancel')}
            pending={forgetting}
            onConfirm={() => void forget()}
            onCancel={() => {
              setConfirming(false)
              requestAnimationFrame(() => forgetButton.current?.focus())
            }}
          />
        )}
        <SaveOutcome outcome={forgot} saved={t('learning.forgotten')} />
      </SettingRow>
    </SettingRows>
  )
}
