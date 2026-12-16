import { createElement } from 'react'
import type { TFunction } from 'i18next'
import { ListOrdered } from 'lucide-react'

import type { MenuItem } from '@/components/ui/menu.tsx'

/** The last item of a More menu of quick actions: it opens `EditActions` through `open`. */
export function editActionsItem(t: TFunction, open: () => void): MenuItem {
  return {
    id: 'editActions',
    label: t('quickActions.edit'),
    icon: createElement(ListOrdered, { 'aria-hidden': true, className: 'size-4' }),
    onSelect: open,
  }
}
