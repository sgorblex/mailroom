import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account } from '@/api/accounts.ts'
import { MAX_VIEW_FOLDERS, type ViewSource } from '@/api/mail.ts'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { Buttons } from './dialog-buttons.tsx'
import { MAIL_NS } from './i18n.ts'
import { FolderSourcesField } from './folder-sources.tsx'

/**
 * *Search in*: folders of any of the accounts picked from their trees, an account's every folder
 * or every account's offered too, searched together in place of the line's account and folder.
 * Done with none picked, the search goes back to the line's own scope (`null`).
 */
export function SearchInDialog({
  accounts,
  sources,
  onCancel,
  onDone,
}: {
  accounts: Account[]
  sources: readonly ViewSource[] | null
  onCancel: () => void
  onDone: (sources: ViewSource[] | null) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [chosen, setChosen] = useState<ViewSource[]>(() => [...(sources ?? [])])
  const title = t('search.in.title')
  return (
    <ResponsiveDialog label={title} size="lg" onCancel={onCancel}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            // React carries the submit through the portal to the search form, which would search.
            event.stopPropagation()
            close(() => {
              onDone(chosen.length === 0 ? null : chosen)
            })
          }}
          className="flex flex-col gap-3"
        >
          <h2 className="text-base font-medium">{title}</h2>
          <FolderSourcesField
            accounts={accounts}
            legend={t('views.folders')}
            chosen={chosen}
            onChange={setChosen}
            everyFolder
            fullNote={t('search.in.full', { count: MAX_VIEW_FOLDERS })}
          />
          <p className="text-sm text-muted-foreground">{t('search.in.note')}</p>
          {/* The list of folders is long: Done and Cancel stay in sight below it as it scrolls. */}
          <div className="sticky bottom-0 bg-background pt-1 *:mt-0">
            <Buttons
              cancel={t('views.cancel')}
              confirm={t('search.in.confirm')}
              disabled={false}
              onCancel={() => {
                close()
              }}
            />
          </div>
        </form>
      )}
    </ResponsiveDialog>
  )
}
