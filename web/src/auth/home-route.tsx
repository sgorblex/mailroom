import type { ReactElement } from 'react'
import { Navigate } from '@tanstack/react-router'

import { ALL_INBOXES } from '@/api/mail.ts'
import { useAppearance, useAuth } from '@/auth/auth-context.ts'
import { HOME_PAGES, offeredHome } from '@/auth/nav-pages.ts'

/** Where `/` goes: the page the user chose to open on (`offeredHome`), All inboxes by default. */
export function HomeRoute(): ReactElement {
  const { appearance } = useAppearance()
  const home = offeredHome(appearance.home, useAuth().features)
  if (home === 'all_inboxes') {
    return <Navigate to="/mail" search={{ view: ALL_INBOXES }} replace />
  }
  return <Navigate to={HOME_PAGES[home]} replace />
}
