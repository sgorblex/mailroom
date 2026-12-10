import { useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { Signature } from '@/api/accounts.ts'

import { MAIL_NS } from './i18n.ts'
import type { HeldSignature } from './signature.ts'

const NONE = 'none'
const EDITED = 'edited'

/** The composer's signature: one of the address's, or none; what the body holds when it is neither. */
export function SignatureSelect({
  signatures,
  held,
  onChange,
}: {
  /** The signatures of the address the message goes from. */
  signatures: Signature[]
  held: HeldSignature
  onChange: (signature: Signature | null) => void
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const id = useId()
  if (signatures.length === 0 && held === null) {
    return null
  }
  const current = signatures.find((each) => held !== null && held !== 'edited' && each.id === held.id)
  const value = held === null ? NONE : current === undefined ? EDITED : String(current.id)
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <label htmlFor={id} className="text-muted-foreground">
        {t('compose.signature')}
      </label>
      <select
        id={id}
        className="h-8 min-w-0 max-w-48 rounded-md border bg-background px-2 text-sm text-foreground pointer-coarse:h-11"
        value={value}
        onChange={(event) => {
          onChange(signatures.find((each) => String(each.id) === event.target.value) ?? null)
        }}
      >
        {signatures.map((each) => (
          <option key={each.id} value={each.id}>
            {each.name}
          </option>
        ))}
        <option value={NONE}>{t('compose.noSignature')}</option>
        {value === EDITED && (
          <option value={EDITED} disabled>
            {t('compose.editedSignature')}
          </option>
        )}
      </select>
    </div>
  )
}
