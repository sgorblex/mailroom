import { createContext } from 'react'

import type { NavPage } from '@/auth/nav-pages.ts'
import type { MenuItem } from '@/components/ui/menu.tsx'

/** What the app shell's header offers, for a screen whose own header stands in for it. */
export interface AppNav {
  pages: NavPage[]
  signOut: MenuItem
  /** Open filter suggestions, beside Filters. */
  suggestions: number
}

/** Provided by the app shell; `null` outside it. */
export const AppNavContext = createContext<AppNav | null>(null)
