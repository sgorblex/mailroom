import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { AccountQuotaBars } from '@/accounts/account-quota.tsx'
import type { AccountSectionProps } from '@/settings/registry.ts'
import { SettingRow } from '@/settings/setting-row.tsx'

export { AccountHandled as AccountHandledMark } from '@/accounts/account-handled.tsx'
export { AccountsList } from '@/accounts/accounts-list.tsx'
export { HandledOrderSetting as HandledOrder } from '@/accounts/handled-order.tsx'
export { AccountIdentity, AccountRunFilters, AccountServer } from '@/accounts/account-sections.tsx'
export { IndexAgeLimit as IndexAge, IndexedFolders } from '@/settings/index-settings.tsx'
export { AccountSignatures as Signatures } from '@/settings/signature-settings.tsx'
export { AccountVacation as Vacation } from '@/settings/vacation-settings.tsx'

export function AccountQuota({ account }: AccountSectionProps): ReactElement {
  const { t } = useTranslation()
  return (
    <SettingRow titleId={`account-quota-${String(account.id)}-title`} title={t('settings.sections.account-quota.title')}>
      <AccountQuotaBars account={account} />
    </SettingRow>
  )
}
