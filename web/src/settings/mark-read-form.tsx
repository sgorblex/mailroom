import { useState, type ReactElement, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { apiErrorMessage } from '@/api/http.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { ROW_BUTTON, SaveOutcome, SettingRow } from '@/settings/setting-row.tsx'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * What "Mark all as read" on a folder with subfolders does first: the folder and its subfolders,
 * or the folder alone. The folder's menu offers the other one second.
 */
export function MarkReadForm(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const saved = auth.status === 'signed-in' ? auth.user.mark_read_subfolders : true
  const [subfolders, setSubfolders] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setOutcome({ kind: 'idle' })
    try {
      await auth.changeMarkReadSubfolders(subfolders)
      setOutcome({ kind: 'saved' })
    } catch (failure) {
      setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('markRead.saveFailed')) })
    } finally {
      setSaving(false)
    }
  }

  const choice = (value: boolean, label: string): ReactElement => (
    <label className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
      <input
        type="radio"
        name="mark-read-subfolders"
        checked={subfolders === value}
        onChange={() => {
          setSubfolders(value)
          setOutcome({ kind: 'idle' })
        }}
      />
      {label}
    </label>
  )

  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow
        titleId="mark-read-title"
        title={t('markRead.title')}
        description={<p id="mark-read-intro">{t('markRead.intro')}</p>}
        control={
          <>
            <fieldset className="flex flex-wrap gap-x-4" aria-describedby="mark-read-intro">
              <legend className="sr-only">{t('markRead.title')}</legend>
              {choice(true, t('markRead.subtree'))}
              {choice(false, t('markRead.folderOnly'))}
            </fieldset>
            <Button type="submit" size="sm" className={ROW_BUTTON} disabled={saving}>
              {t('markRead.save')}
            </Button>
          </>
        }
      >
        <SaveOutcome outcome={outcome} saved={t('markRead.saved')} />
      </SettingRow>
    </form>
  )
}
