import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'

import type { AnsweringDraft } from '@/api/mail.ts'

import { useLiveEvents } from './live-context.ts'
import { refreshLive } from './live-refresh.ts'
import { answeringQuery } from './queries.ts'
import { isSameFolder, loadedFolders, useTriage } from './triage-context.ts'

const NONE: AnsweringDraft[] = []

/**
 * The user's drafts that answer one of `messageIds` (none asked about: none), kept up to date as
 * drafts come and go. Only an addition to what is read: none while they load or cannot be read.
 */
export function useAnsweringDrafts(messageIds: readonly (string | null | undefined)[]): AnsweringDraft[] {
  const queryClient = useQueryClient()
  const { folders } = useTriage()
  const asked = answeringQuery([...new Set(messageIds.filter((id) => id != null))])
  const { data } = useQuery({ ...asked, placeholderData: keepPreviousData })
  useLiveEvents((event) => {
    if (event.type !== 'folder_changed' || asked.enabled === false) {
      return
    }
    // Drafts are in Drafts, or Gmail's All Mail; a folder not known to be another may be either.
    const role = loadedFolders(folders[event.account])?.find((folder) => isSameFolder(folder.path, event.folder))?.role
    if (role === undefined || role === 'drafts' || role === 'all') {
      refreshLive(queryClient, asked.queryKey)
    }
  })
  return data ?? NONE
}
