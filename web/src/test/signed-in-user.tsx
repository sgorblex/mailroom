import { useState, type ReactElement, type ReactNode } from 'react'
import { vi } from 'vitest'

import { changeAppearance, changeInboxSubfolders, changeShownViews, type Feature, type User } from '@/api/auth.ts'
import { AuthContext } from '@/auth/auth-context.ts'

/** Signed in as `user`, whose All inboxes, sidebar views and appearance choices are saved as the app saves them. */
export function SignedIn({ user, features, children }: { user: User; features: ReadonlySet<Feature>; children: ReactNode }): ReactElement {
  const [shown, setShown] = useState(user)
  const reject = (): Promise<void> => Promise.reject(new Error('not in this test'))
  return (
    <AuthContext
      value={{
        status: 'signed-in',
        user: shown,
        features,
        signIn: reject,
        signOut: reject,
        changeTimeZone: reject,
        changeMarkReadSubfolders: reject,
        changeIndexMaxAge: reject,
        changeConversations: reject,
        changeImageProxy: reject,
        changeImagesOnArrival: reject,
        changeInboxSubfolders: async (included) => {
          setShown(await changeInboxSubfolders(included))
        },
        changeShownViews: async (views) => {
          setShown(await changeShownViews(views))
        },
        changeUndoSend: reject,
        changeNotificationActions: reject,
        changeLearning: reject,
        changeAppearance: async (change) => {
          setShown(await changeAppearance(change))
        },
        recheck: vi.fn(),
      }}
    >
      {children}
    </AuthContext>
  )
}
