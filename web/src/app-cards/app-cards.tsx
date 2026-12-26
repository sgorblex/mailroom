import { useEffect, useState, type ReactElement } from 'react'

import { TOUCH_QUERY, useMediaQuery } from '@/lib/media-query.ts'
import { needsHomeScreen } from '@/push/push.ts'

import { InstallCard } from './install-card.tsx'
import { installDue } from './install-dismissals.ts'
import { useInstallPrompt } from './install-prompt.ts'
import { PushCard } from './push-card.tsx'
import { usePushOffer } from './push-offer.ts'

/** How long the page just opened has to settle before a card shows over it. */
export const CARD_AFTER_MS = 4_000

/**
 * The suggestions the app makes about this device, in a card at the foot of the window
 * (`docs/REQUIREMENTS.md` — *Suggestion cards*): installing the app, on a phone or a tablet, else
 * push notifications, where the instance has `mail`. The first card shown is the only one until
 * the page loads again.
 */
export function AppCards({ username, mail }: { username: string; mail: boolean }): ReactElement | null {
  const [settled, setSettled] = useState(false)
  const [card, setCard] = useState<'install' | 'push' | null>(null)
  const [closed, setClosed] = useState(false)
  const [due] = useState(installDue)
  const touch = useMediaQuery(TOUCH_QUERY, false)
  const install = useInstallPrompt()
  const installOffered = settled && due && touch && (install !== null || needsHomeScreen())
  const pushOffered = usePushOffer(settled && mail)

  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(true)
    }, CARD_AFTER_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [])

  if (card === null && (installOffered || pushOffered)) {
    setCard(installOffered ? 'install' : 'push')
  }

  const close = (): void => {
    setClosed(true)
  }
  if (closed) {
    return null
  }
  if (card === 'install' && installOffered) {
    return <InstallCard install={install} onClose={close} />
  }
  return card === 'push' && pushOffered ? <PushCard username={username} onClose={close} /> : null
}
