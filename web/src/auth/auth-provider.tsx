import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'

import {
  changeAppearance as saveAppearance,
  changeConversations as saveConversations,
  changeImageProxy as saveImageProxy,
  changeImagesOnArrival as saveImagesOnArrival,
  changeInboxSubfolders as saveInboxSubfolders,
  changeLearning as saveLearning,
  changeShownViews as saveShownViews,
  changeIndexMaxAge as saveIndexMaxAge,
  changeMarkReadSubfolders as saveMarkReadSubfolders,
  changeTimeZone as saveTimeZone,
  changeNotificationActions as saveNotificationActions,
  changeUndoSend as saveUndoSend,
  fetchSession,
  login,
  logout,
  type Appearance,
  type Feature,
  type ImagesOnArrival,
  type Learning,
  type NotificationAction,
  type User,
} from '@/api/auth.ts'
import { onSessionEnded } from '@/api/http.ts'
import { AuthContext, type AuthContextValue, type AuthState } from '@/auth/auth-context.ts'
import { setRouteFeatures } from '@/auth/feature-route.tsx'
import { browserTimeZone } from '@/lib/time-zone.ts'
import { dropSubscriptionHere } from '@/push/push.ts'

const NO_FEATURES: ReadonlySet<Feature> = new Set()

/**
 * Asks the API once who this browser is signed in as and what the instance runs, then tracks
 * sign-in and sign-out. The features stay as they were across both. A user with no home time zone
 * gets the browser's, saved once per sign-in. Signing out drops this browser's push subscription.
 */
export function AuthProvider({ children }: { children: ReactNode }): ReactElement {
  const [state, setState] = useState<AuthState>({ status: 'checking' })
  const [features, setFeatures] = useState<ReadonlySet<Feature>>(NO_FEATURES)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchSession(controller.signal).then(
      ({ user, features: enabled }) => {
        setRouteFeatures(enabled)
        setFeatures(enabled)
        setState(user === null ? { status: 'signed-out' } : { status: 'signed-in', user })
      },
      () => {
        if (!controller.signal.aborted) {
          setState({ status: 'unreachable' })
        }
      },
    )
    return () => {
      controller.abort()
    }
  }, [attempt])

  useEffect(() => {
    onSessionEnded(() => {
      setState((current) =>
        current.status === 'signed-in' ? { status: 'signed-out', ended: true } : current,
      )
    })
    return () => {
      onSessionEnded(null)
    }
  }, [])

  const updateUser = useCallback((user: User) => {
    setState((current) =>
      current.status === 'signed-in' && current.user.username === user.username
        ? { status: 'signed-in', user }
        : current,
    )
  }, [])

  const filledFor = useRef<string | null>(null)
  useEffect(() => {
    if (state.status !== 'signed-in') {
      filledFor.current = null
      return
    }
    if (state.user.time_zone !== null) {
      return
    }
    const { username } = state.user
    if (filledFor.current === username) {
      return
    }
    filledFor.current = username
    saveTimeZone(browserTimeZone()).then(updateUser, () => undefined)
  }, [state, updateUser])

  const changeTimeZone = useCallback(
    async (timeZone: string | null) => {
      updateUser(await saveTimeZone(timeZone))
    },
    [updateUser],
  )

  const changeMarkReadSubfolders = useCallback(
    async (subfolders: boolean) => {
      updateUser(await saveMarkReadSubfolders(subfolders))
    },
    [updateUser],
  )

  const changeIndexMaxAge = useCallback(
    async (days: number | null) => {
      updateUser(await saveIndexMaxAge(days))
    },
    [updateUser],
  )

  const changeConversations = useCallback(
    async (conversations: boolean) => {
      updateUser(await saveConversations(conversations))
    },
    [updateUser],
  )

  const changeImageProxy = useCallback(
    async (proxied: boolean) => {
      updateUser(await saveImageProxy(proxied))
    },
    [updateUser],
  )

  const changeImagesOnArrival = useCallback(
    async (whose: ImagesOnArrival) => {
      updateUser(await saveImagesOnArrival(whose))
    },
    [updateUser],
  )

  const changeInboxSubfolders = useCallback(
    async (included: boolean) => {
      updateUser(await saveInboxSubfolders(included))
    },
    [updateUser],
  )

  const changeShownViews = useCallback(
    async (views: readonly string[]) => {
      updateUser(await saveShownViews(views))
    },
    [updateUser],
  )

  const changeUndoSend = useCallback(
    async (seconds: number) => {
      updateUser(await saveUndoSend(seconds))
    },
    [updateUser],
  )

  const changeNotificationActions = useCallback(
    async (actions: readonly NotificationAction[]) => {
      updateUser(await saveNotificationActions(actions))
    },
    [updateUser],
  )

  const changeLearning = useCallback(
    async (learning: Learning) => {
      updateUser(await saveLearning(learning))
    },
    [updateUser],
  )

  const changeAppearance = useCallback(
    async (change: Partial<Appearance>) => {
      updateUser(await saveAppearance(change))
    },
    [updateUser],
  )

  const signIn = useCallback(async (username: string, password: string) => {
    const user = await login(username, password)
    setState({ status: 'signed-in', user })
  }, [])

  const signOut = useCallback(async () => {
    // The session's push device goes with it on the server; the browser's subscription goes here.
    await dropSubscriptionHere()
    await logout()
    setState({ status: 'signed-out' })
  }, [])

  const recheck = useCallback(() => {
    setState({ status: 'checking' })
    setAttempt((value) => value + 1)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, features, signIn, signOut, changeTimeZone, changeMarkReadSubfolders, changeIndexMaxAge, changeConversations, changeImageProxy, changeImagesOnArrival, changeInboxSubfolders, changeShownViews, changeUndoSend, changeNotificationActions, changeLearning, changeAppearance, recheck }),
    [state, features, signIn, signOut, changeTimeZone, changeMarkReadSubfolders, changeIndexMaxAge, changeConversations, changeImageProxy, changeImagesOnArrival, changeInboxSubfolders, changeShownViews, changeUndoSend, changeNotificationActions, changeLearning, changeAppearance, recheck],
  )
  return <AuthContext value={value}>{children}</AuthContext>
}
