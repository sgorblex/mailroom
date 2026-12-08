import { useState, type ReactElement } from 'react'

import type { AccountId } from '@/api/accounts.ts'
import { importDraft, type ImportSource } from '@/api/mail.ts'

import { useCompose } from './compose-context.ts'
import { ImportDialog } from './import-dialog.tsx'

/**
 * Importing a message built elsewhere as a new draft of the account shown: `start` opens the
 * dialog, which `dialog` is while open; once saved, the draft opens in the composer.
 */
export function useImportDraft(accountId: AccountId): { start: () => void; dialog: ReactElement | null } {
  const compose = useCompose()
  const [importing, setImporting] = useState<string | null>(null)

  /** A new draft of the account shown, under `composeId`, opened in the composer once saved. */
  function imported(composeId: string, ref: string | null): void {
    setImporting(null)
    compose.start(ref === null ? { kind: 'recover', account: accountId, composeId } : { kind: 'draft', ref })
  }

  const importAs = (composeId: string) => (source: ImportSource) =>
    importDraft(
      { account: accountId, compose_id: composeId, ref: null, from: null, to: null, cc: null, bcc: null, subject: null },
      source,
    )

  return {
    start: () => {
      setImporting(crypto.randomUUID())
    },
    dialog:
      importing === null ? null : (
        <ImportDialog
          replacing={false}
          onImport={importAs(importing)}
          onDone={(draft) => {
            imported(importing, draft.ref)
          }}
          onCancel={() => {
            setImporting(null)
          }}
        />
      ),
  }
}
