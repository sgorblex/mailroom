import { useContext, useId, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Menu as MenuIcon } from 'lucide-react'

import { AppNavContext } from '@/auth/app-nav-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

/** ☰, opening a drawer with the app's pages; a dot on it while filter suggestions are open, whose count is in there. */
export function DrawerButton({
  label,
  open,
  onOpen,
  className,
  ref,
}: {
  label: string
  open: boolean
  onOpen: () => void
  className?: string
  ref?: RefObject<HTMLButtonElement | null>
}): ReactElement {
  const { t } = useTranslation()
  const suggestions = useContext(AppNavContext)?.suggestions ?? 0
  const id = useId()
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon"
      className={cn('relative', className)}
      aria-label={label}
      aria-describedby={suggestions > 0 ? id : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      <MenuIcon aria-hidden="true" />
      {suggestions > 0 && (
        <span className="absolute top-1 right-1 size-2 rounded-full bg-primary">
          <span id={id} className="sr-only">{t('nav.suggestions', { count: suggestions })}</span>
        </span>
      )}
    </Button>
  )
}
