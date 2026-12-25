import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SaveOutcome, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/** Whether the remote images the user shows load through Mailroom or straight from their servers. */
export function ImageProxyForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.image_proxy : SETTING_DEFAULTS.image_proxy
  const [proxied, setProxied] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeImageProxy(proxied)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('imageProxy.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="image-proxy-title"
        level={4}
        title={t('imageProxy.title')}
        description={
          <>
            <p id="image-proxy-intro">{t('imageProxy.intro')}</p>
            <DefaultHint id="image-proxy-default" value={SETTING_DEFAULTS.image_proxy ? t('settings.on') : t('settings.off')} />
          </>
        }
        control={
          <>
            <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
              <input
                type="checkbox"
                name="image_proxy"
                aria-describedby="image-proxy-intro image-proxy-default"
                checked={proxied}
                onChange={(event) => {
                  setProxied(event.target.checked)
                  setOutcome({ kind: 'idle' })
                }}
              />
              {t('imageProxy.use')}
            </label>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('imageProxy.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('imageProxy.saved')} />
      </SettingRow>
    </form>
  )
}
