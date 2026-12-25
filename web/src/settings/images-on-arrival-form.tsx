import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { IMAGES_ON_ARRIVAL } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/** Whose remote images Mailroom fetches as mail arrives; out of reach while the image proxy is off. */
export function ImagesOnArrivalForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const user = auth.status === 'signed-in' ? auth.user : SETTING_DEFAULTS
  const [whose, setWhose] = useState(user.images_on_arrival)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeImagesOnArrival(whose)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('imagesOnArrival.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="images-on-arrival-title"
        level={4}
        title={t('imagesOnArrival.title')}
        description={
          <>
            <p id="images-on-arrival-intro">{t('imagesOnArrival.intro')}</p>
            <DefaultHint id="images-on-arrival-default" value={t(`imagesOnArrival.${SETTING_DEFAULTS.images_on_arrival}`)} />
          </>
        }
        control={
          <>
            <fieldset
              className="flex flex-col disabled:opacity-60"
              disabled={!user.image_proxy}
              aria-describedby="images-on-arrival-intro images-on-arrival-default"
            >
              <legend className="sr-only">{t('imagesOnArrival.title')}</legend>
              {IMAGES_ON_ARRIVAL.map((choice) => (
                <label key={choice} className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
                  <input
                    type="radio"
                    name="images-on-arrival"
                    aria-describedby={choice === 'everyone' ? 'images-on-arrival-everyone' : undefined}
                    checked={whose === choice}
                    onChange={() => {
                      setWhose(choice)
                      setOutcome({ kind: 'idle' })
                    }}
                  />
                  {t(`imagesOnArrival.${choice}`)}
                </label>
              ))}
              <p id="images-on-arrival-everyone" className="text-xs text-muted-foreground">
                {t('imagesOnArrival.everyoneNote')}
              </p>
            </fieldset>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving || !user.image_proxy}>
              {t('imagesOnArrival.save')}
            </Button>
          </>
        }
      >
        {!user.image_proxy && <p className="text-sm">{t('imagesOnArrival.needsProxy')}</p>}
        <SaveOutcome outcome={outcome} saved={t('imagesOnArrival.saved')} />
      </SettingRow>
    </form>
  )
}
