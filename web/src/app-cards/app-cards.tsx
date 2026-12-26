import { useEffect, useState, type ReactElement } from 'react'

import { TOUCH_QUERY, useMediaQuery } from '@/lib/media-query.ts'
import { needsHomeScreen } from '@/push/push.ts'

import { InstallCard } from './install-card.tsx'
import { installDue } from './install-dismissals.ts'
import { useInstallPrompt } from './install-prompt.ts'

/** How long the page just opened has to settle before a card shows over it. */
export const CARD_AFTER_MS = 4_000

/**
 * The suggestions the app makes about this device, in a card at the foot of the window
 * (`docs/REQUIREMENTS.md` — *Suggestion cards*): installing the app, on a phone or a tablet.
 */
export function AppCards(): ReactElement | null {
  const [settled, setSettled] = useState(false)
  const [closed, setClosed] = useState(false)
  const [due] = useState(installDue)
  const touch = useMediaQuery(TOUCH_QUERY, false)
  const install = useInstallPrompt()

  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(true)
    }, CARD_AFTER_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [])

  if (!settled || closed || !due || !touch || (install === null && !needsHomeScreen())) {
    return null
  }
  return (
    <InstallCard
      install={install}
      onClose={() => {
        setClosed(true)
      }}
    />
  )
}
