import { createElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { NavPage } from '@/auth/nav-pages.ts'
import type { MenuItem } from '@/components/ui/menu.tsx'

/** The menu items for `pages`, then Sign out. */
export function usePageMenuItems(pages: NavPage[], signOut: MenuItem): MenuItem[] {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return [
    ...pages.map((page) => ({
      label: t(page.label),
      icon: createElement(page.icon, { 'aria-hidden': true }),
      onSelect: () => {
        void navigate({ to: page.to })
      },
    })),
    signOut,
  ]
}
