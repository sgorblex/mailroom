import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { MailCheck, MailQuestionMark, MailX } from 'lucide-react'

import type { MessageView } from '@/api/mail.ts'

import { addressLabel } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { ReceiptNote } from './receipt-note.tsx'

type Back = NonNullable<MessageView['receipts_back']>[number]

/** Past this many, the receipts are counted, and listed on request. */
const LISTED = 2

/**
 * The read receipts that came back for a message of the user's own that asked for them, or that it
 * asked. A receipt is what its sender's mail app says, so it is told as coming from them.
 */
export function ReceiptsBack({ view }: { view: MessageView }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const back = view.receipts_back
  if (back === null) {
    return null
  }
  if (back.length === 0) {
    return (
      <ReceiptNote Icon={MailQuestionMark} at={null} done={false}>
        {t('receipt.asked')}
      </ReceiptNote>
    )
  }
  const asked = back.filter((receipt) => receipt.asked).length
  const lines = back.map((receipt) => <Line key={receipt.address} receipt={receipt} view={view} />)
  return (
    <section aria-label={t('receipt.backLabel')} className="flex flex-col gap-1">
      {back.length <= LISTED ? (
        lines
      ) : (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {t('receipt.back.count', { count: back.length })}
            {asked < back.length && ` · ${t('receipt.back.elsewhere', { count: back.length - asked })}`}
          </summary>
          <div className="mt-1 flex flex-col gap-1">{lines}</div>
        </details>
      )}
      <p className="ps-6 text-xs text-muted-foreground">{t('receipt.backHint')}</p>
    </section>
  )
}

function Line({ receipt, view }: { receipt: Back; view: MessageView }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const person = [...view.to, ...view.cc].find((each) => each.address.toLowerCase() === receipt.address)
  // Always with the address: a receipt is its sender's word, and the name is only this message's.
  const label = person === undefined ? receipt.address : addressLabel(person)
  const name = label === receipt.address ? label : `${label} (${receipt.address})`
  return (
    <ReceiptNote
      Icon={receipt.opened ? MailCheck : MailX}
      at={receipt.received}
      done={receipt.opened && receipt.asked}
      hint={receipt.asked ? undefined : t('receipt.back.notAsked')}
    >
      {t(receipt.opened ? 'receipt.back.opened' : 'receipt.back.deleted', { name })}
    </ReceiptNote>
  )
}
