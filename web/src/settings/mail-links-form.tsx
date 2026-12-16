import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button.tsx'
import { MAILTO_HANDLER } from '@/lib/mail-links.ts'
import { ROW_BUTTON, SaveOutcome, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * Asks the browser to open `mailto:` links in Mailroom. The browser confirms with the user (in
 * Chrome, an icon in the address bar) and tells the page nothing of it: only a refusal it throws
 * is said here. An installed app claims the links through its manifest already.
 */
export function MailLinksForm(): ReactElement {
  const { t } = useTranslation()
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  function register(): void {
    try {
      navigator.registerProtocolHandler('mailto', new URL(MAILTO_HANDLER, window.location.origin).href)
      setOutcome({ kind: 'saved' })
    } catch {
      setOutcome({ kind: 'failed', message: t('mailLinks.failed') })
    }
  }

  return (
    <SettingRow
      titleId="mail-links-title"
      title={t('mailLinks.title')}
      description={<p id="mail-links-intro">{t('mailLinks.intro')}</p>}
      control={
        <Button type="button" size="sm" className={ROW_BUTTON} aria-describedby="mail-links-intro" onClick={register}>
          {t('mailLinks.use')}
        </Button>
      }
    >
      <SaveOutcome outcome={outcome} saved={t('mailLinks.asked')} />
    </SettingRow>
  )
}
