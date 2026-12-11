import { useSyncExternalStore, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { useAuth } from '@/auth/auth-context.ts'
import { useSignInWays } from '@/auth/sso.ts'
import { PasswordForm } from '@/settings/password-form.tsx'
import { Sessions } from '@/settings/sessions.tsx'
import { EditorRow } from '@/settings/setting-row.tsx'

export { LinkedSignIn as LinkedSignIns } from '@/settings/linked-sign-in.tsx'

/** How many times the password was changed here: each lists the sessions left again. */
let passwordChanges = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Shown while passwords are on: a row whose Change opens the form below it. */
export function Password(): ReactElement | null {
  const { t } = useTranslation()
  const { passwords } = useSignInWays()
  const auth = useAuth()
  // One who signed up through the identity provider has none to change, until an admin sets one.
  if (passwords !== true || (auth.status === 'signed-in' && !auth.user.has_password)) {
    return null
  }
  return (
    <EditorRow titleId="password-title" title={t('settings.sections.password.title')} open={t('settings.change')} openName={t('profile.changePassword')}>
      {() => (
        <PasswordForm
          onChanged={() => {
            passwordChanges += 1
            for (const listener of listeners) {
              listener()
            }
          }}
        />
      )}
    </EditorRow>
  )
}

export function SignedInSessions(): ReactElement {
  return <Sessions reloadKey={useSyncExternalStore(subscribe, () => passwordChanges)} />
}
