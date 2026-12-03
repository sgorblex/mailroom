import { Download } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { auditExportUrl, ruleSetsExportUrl } from '@/api/export.ts'
import { useFeature } from '@/auth/auth-context.ts'
import { buttonVariants } from '@/components/ui/button-variants.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'
import { ROW_BUTTON, SettingRow, SettingRows } from '@/settings/setting-row.tsx'

/**
 * The user's own data to keep: their rule sets where the instance runs filters, and their audit
 * trail, whole or from one day to another in their time zone. The API names each file.
 */
export function YourData(): ReactElement {
  const { t } = useTranslation()
  const filters = useFeature('filters')
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
  const reversed = since !== '' && until !== '' && until < since

  return (
    <section aria-labelledby="your-data-title">
      <h3 id="your-data-title" className="sr-only">
        {t('yourData.title')}
      </h3>
      <SettingRows>
        {filters && (
          <SettingRow
            level={4}
            titleId="your-data-rule-sets"
            title={t('yourData.ruleSets')}
            description={<p>{t('yourData.ruleSetsHint')}</p>}
            control={<DownloadLink url={ruleSetsExportUrl()} label={t('yourData.downloadRuleSets')} />}
          />
        )}
        <SettingRow
          level={4}
          titleId="your-data-activity"
          title={t('yourData.activity')}
          description={<p>{t('yourData.activityHint')}</p>}
          control={
            <>
              <label className="flex flex-col gap-1 text-sm">
                {t('yourData.since')}
                <Input
                  type="date"
                  className="pointer-coarse:h-11"
                  value={since}
                  aria-invalid={reversed}
                  aria-describedby={reversed ? 'your-data-reversed' : undefined}
                  onChange={(event) => {
                    setSince(event.target.value)
                  }}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t('yourData.until')}
                <Input
                  type="date"
                  className="pointer-coarse:h-11"
                  value={until}
                  aria-invalid={reversed}
                  aria-describedby={reversed ? 'your-data-reversed' : undefined}
                  onChange={(event) => {
                    setUntil(event.target.value)
                  }}
                />
              </label>
              {reversed ? (
                <Button variant="outline" size="sm" className={cn('self-end', ROW_BUTTON)} disabled>
                  <Download aria-hidden="true" />
                  {t('yourData.downloadActivity')}
                </Button>
              ) : (
                <DownloadLink url={auditExportUrl(since, until)} label={t('yourData.downloadActivity')} />
              )}
            </>
          }
        >
          {reversed && (
            <p id="your-data-reversed" role="alert" className="text-sm text-destructive">
              {t('yourData.reversed')}
            </p>
          )}
        </SettingRow>
      </SettingRows>
    </section>
  )
}

function DownloadLink({ url, label }: { url: string; label: string }): ReactElement {
  return (
    <a href={url} download className={buttonVariants({ variant: 'outline', size: 'sm', className: cn('self-end', ROW_BUTTON) })}>
      <Download aria-hidden="true" />
      {label}
    </a>
  )
}
