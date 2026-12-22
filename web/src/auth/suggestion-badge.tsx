import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils.ts'

/** Beside Filters: how many filter suggestions are open, said in full to a screen reader. */
export function SuggestionBadge({ count, className }: { count: number; className?: string }): ReactElement | null {
  const { t } = useTranslation()
  if (count === 0) {
    return null
  }
  return (
    <span className={cn('rounded-full bg-primary px-1.5 text-xs leading-5 font-medium text-primary-foreground tabular-nums', className)}>
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t('nav.suggestions', { count })}</span>
    </span>
  )
}
