import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import type { AccountId } from '@/api/accounts.ts'
import { isBuiltInView, type ViewKey } from '@/api/mail.ts'

import { MAIL_NS } from './i18n.ts'
import { folderName } from './messages.ts'
import { viewsQuery } from './queries.ts'
import { isSameFolder, useAccountFolders } from './triage-context.ts'
import { builtInViewName } from './views.ts'

/** What the list shows, named: the search's results, a view, or the folder. */
export function useShownTitle(accountId: AccountId, folder: string | null, view: ViewKey | null, searching: boolean): string {
  const { t } = useTranslation(MAIL_NS)
  const saved = useQuery(viewsQuery()).data
  // Read here too: off the desktop layout the folder pane is mounted only in its drawer.
  const { state } = useAccountFolders(accountId)
  const folders = state.kind === 'loaded' ? state.value : undefined
  if (searching) {
    return t('list.results')
  }
  if (view !== null) {
    return isBuiltInView(view) ? builtInViewName(t, view) : (saved?.find((each) => each.id === view)?.name ?? t('mail.title'))
  }
  if (folder === null) {
    return t('mail.title')
  }
  const found = folders?.find((each) => isSameFolder(each.path, folder))
  return found === undefined ? folder : folderName(t, found)
}
