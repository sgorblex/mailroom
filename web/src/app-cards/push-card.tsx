import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { pushFailure } from '@/push/push-failure.ts'
import { PushError, turnPushOn } from '@/push/push.ts'

import { AppCard } from './app-card.tsx'
import { pushCardAnswered } from './push-offer.ts'

/** Suggests turning push on in this browser for `username`: the settings' switch, one tap away. */
export function PushCard({ username, onClose }: { username: string; onClose: () => void }): ReactElement {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  function answered(): void {
    pushCardAnswered()
    onClose()
  }

  async function turnOn(): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      await turnPushOn(username)
      answered()
    } catch (error) {
      if (error instanceof PushError && error.reason === 'denied') {
        // The browser asked, and the user said no.
        answered()
      } else {
        setFailure(pushFailure(t, error, true))
        setBusy(false)
      }
    }
  }

  return (
    <AppCard
      icon={<Bell aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />}
      title={t('pushCard.title')}
      body={t('pushCard.body')}
      buttons={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={answered}>
            {t('appCards.notNow')}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void turnOn()}>
            {t('pushCard.turnOn')}
          </Button>
        </>
      }
    >
      {failure !== null && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
    </AppCard>
  )
}
