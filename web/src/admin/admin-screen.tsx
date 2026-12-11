import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Outlet } from '@tanstack/react-router'

import { useAuth } from '@/auth/auth-context.ts'
import { usePageTitle } from '@/lib/page-title.ts'
import { PANEL } from '@/settings/setting-row.tsx'
import { UnsavedGuard } from '@/settings/unsaved-guard.tsx'
import { InstanceSettingsForm } from '@/users/instance-settings-form.tsx'
import { UsersScreen } from '@/users/users-screen.tsx'

import { HealthTab } from './health-tab.tsx'
import { ADMIN_TABS } from './tabs.ts'

/** `/admin`: what admins manage, a tab each; told apart from a user's own settings. */
export function AdminLayout(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const isAdmin = auth.status === 'signed-in' && auth.user.is_admin
  // A tab names itself.
  usePageTitle(isAdmin ? null : t('admin.title'))
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('admin.title')}</h1>
      {isAdmin ? (
        <>
          <nav aria-label={t('admin.menu')} className="border-b">
            <ul className="-mb-px flex gap-1 overflow-x-auto text-sm">
              {ADMIN_TABS.map((tab) => (
                <li key={tab.id} className="shrink-0">
                  <Link
                    to={tab.to}
                    className="flex items-center border-b-2 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
                    activeProps={{ className: 'border-primary font-medium', 'aria-current': 'page' }}
                    inactiveProps={{ className: 'border-transparent text-muted-foreground hover:text-foreground' }}
                  >
                    {t(`admin.tabs.${tab.id}`)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <UnsavedGuard className="flex min-w-0 flex-col gap-6 pt-2">
            <Outlet />
          </UnsavedGuard>
        </>
      ) : (
        <p role="alert">{t('admin.adminsOnly')}</p>
      )}
    </main>
  )
}

/** `/admin/users`. */
export function AdminUsers(): ReactElement {
  const { t } = useTranslation()
  usePageTitle(t('admin.tabs.users'), t('admin.title'))
  return <UsersScreen />
}

/** `/admin/health`. */
export function AdminHealth(): ReactElement {
  const { t } = useTranslation()
  usePageTitle(t('admin.tabs.health'), t('admin.title'))
  return <HealthTab />
}

/** `/admin/settings`: the instance's settings. */
export function AdminSettings(): ReactElement {
  const { t } = useTranslation()
  usePageTitle(t('admin.tabs.settings'), t('admin.title'))
  return (
    <div className={PANEL}>
      <InstanceSettingsForm />
    </div>
  )
}
