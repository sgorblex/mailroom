import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useBlocker } from '@tanstack/react-router'

import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'

import { UnsavedChanges, UnsavedContext } from './unsaved.ts'

/**
 * Holds forms: while one of them has changes not saved, leaving for another page asks first, the
 * browser's own prompt standing in for a reload or a closed tab.
 */
export function UnsavedGuard({ className, children }: { className?: string; children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  const [unsaved] = useState(() => new UnsavedChanges())
  const content = useRef<HTMLDivElement>(null)
  const blocker = useBlocker({
    shouldBlockFn: ({ current: here, next }) => here.pathname !== next.pathname && unsaved.any(),
    enableBeforeUnload: () => unsaved.any(),
    withResolver: true,
  })

  useEffect(() => {
    const element = content.current
    return element === null ? undefined : unsaved.watch(element)
  }, [unsaved])

  return (
    <>
      <div ref={content} className={className}>
        <UnsavedContext value={unsaved}>{children}</UnsavedContext>
      </div>
      {blocker.status === 'blocked' && (
        <Dialog label={t('settings.unsaved.title')} onCancel={blocker.reset}>
          <h2 className="font-medium">{t('settings.unsaved.title')}</h2>
          <p className="mt-2 text-sm">{t('settings.unsaved.body')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={blocker.reset}>
              {t('settings.unsaved.stay')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="pointer-coarse:h-11"
              onClick={() => {
                unsaved.drop()
                blocker.proceed()
              }}
            >
              {t('settings.unsaved.leave')}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  )
}
