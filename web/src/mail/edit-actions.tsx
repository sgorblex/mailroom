import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { QuickAction } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { QuickActionList } from '@/components/quick-action-list.tsx'
import { Button } from '@/components/ui/button.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { MAIL_NS } from './i18n.ts'

/**
 * The order of the quick actions (`appearance.quick_actions`, as in the Settings), changed where
 * the actions are: a sheet on a phone, a dialog elsewhere. Each move is saved at once, and the
 * bars behind follow it; one that fails is undone, and says so.
 */
export function EditActions({ onClose }: { onClose: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { t: common } = useTranslation()
  const { appearance, save } = useAppearance()
  const titleId = useId()
  const introId = useId()
  // Shown before the server has it; undone where it refuses.
  const [order, setOrder] = useState<QuickAction[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const shown = order ?? appearance.quick_actions

  const choose = (next: QuickAction[]): void => {
    setOrder(next)
    setFailure(null)
    save({ quick_actions: next }).then(
      () => {
        setOrder((current) => (current === next ? null : current))
      },
      (error: unknown) => {
        setOrder((current) => (current === next ? null : current))
        setFailure(apiErrorMessage(error, common('appearance.saveFailed')))
      },
    )
  }

  return (
    <ResponsiveDialog label={t('quickActions.title')} onCancel={onClose}>
      {(close) => (
        <div className="flex w-96 max-w-full flex-col gap-3">
          <h2 id={titleId} className="text-base font-medium">
            {t('quickActions.title')}
          </h2>
          <p id={introId} className="text-sm text-muted-foreground">
            {t('quickActions.intro')}
          </p>
          <QuickActionList order={shown} onChange={choose} labelledBy={titleId} describedBy={introId} />
          {failure !== null && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              type="button"
              onClick={() => {
                close()
              }}
            >
              {t('quickActions.done')}
            </Button>
          </div>
        </div>
      )}
    </ResponsiveDialog>
  )
}
