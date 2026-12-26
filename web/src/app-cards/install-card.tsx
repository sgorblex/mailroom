import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Share, SquarePlus } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'

import { AppCard } from './app-card.tsx'
import { dismissInstall } from './install-dismissals.ts'

/** Suggests installing the app: with a button where the browser can be asked (`install`), else
 * with the two steps of an iPhone or iPad, which has nothing to ask. */
export function InstallCard({ install, onClose }: { install: (() => Promise<boolean>) | null; onClose: () => void }): ReactElement {
  const { t } = useTranslation()

  function notNow(): void {
    dismissInstall()
    onClose()
  }

  async function accept(ask: () => Promise<boolean>): Promise<void> {
    // The browser may refuse to ask: the card then goes for now, as nothing was answered.
    const accepted = await ask().catch(() => null)
    if (accepted === false) {
      dismissInstall()
    }
    onClose()
  }

  return (
    <AppCard
      // The head's, which is staging's on staging: what the home screen will show.
      icon={
        <img
          src={document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? '/apple-touch-icon.png'}
          alt=""
          className="size-10 shrink-0 rounded-lg"
        />
      }
      title={t('installCard.title')}
      body={t(install === null ? 'installCard.bodyIos' : 'installCard.body')}
      buttons={
        <>
          <Button type="button" variant="outline" onClick={notNow}>
            {t('appCards.notNow')}
          </Button>
          {install !== null && (
            <Button type="button" onClick={() => void accept(install)}>
              {t('installCard.install')}
            </Button>
          )}
        </>
      }
    >
      {install === null && (
        <ol className="flex flex-col gap-2">
          <li className="flex items-center gap-2">
            <Share aria-hidden="true" className="size-4 shrink-0 text-primary" />
            {t('installCard.stepShare')}
          </li>
          <li className="flex items-center gap-2">
            <SquarePlus aria-hidden="true" className="size-4 shrink-0 text-primary" />
            {t('installCard.stepAdd')}
          </li>
        </ol>
      )}
    </AppCard>
  )
}
