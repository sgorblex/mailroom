import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type SubmitEvent,
} from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { ApiRequestError, apiErrorMessage } from '@/api/http.ts'
import {
  changeAdmin,
  createUser,
  listBlockedSignIns,
  listUsers,
  removeUser,
  resetPassword,
  signOutUser,
  unblockSignIn,
  type ListedUser,
} from '@/api/users.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { useSignInWays } from '@/auth/sso.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { useLoad } from '@/lib/use-load.ts'
import { userErrorMessage } from '@/users/messages.ts'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@/users/password.ts'

type ListState =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'loaded'; users: ListedUser[] }

/** The admin area's *Users*: admins add and remove users, reset their passwords and make them admins. */
export function UsersScreen(): ReactElement {
  const { t } = useTranslation()
  const auth = useAuth()
  const self = auth.status === 'signed-in' ? auth.user : null
  const timeZone = useTimeZone()
  const { passwords, sso } = useSignInWays()
  const [list, setList] = useState<ListState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => {
    setAttempt((value) => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    listUsers(controller.signal).then(
      (users) => {
        setList({ kind: 'loaded', users })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setList({ kind: 'failed', message: apiErrorMessage(error, t('users.loadFailed')) })
        }
      },
    )
    return () => {
      controller.abort()
    }
  }, [attempt, t])

  return (
    <>
      {/* Its tab shows the name already. */}
      <h2 className="sr-only">{t('users.title')}</h2>
      {list.kind === 'loading' && (
        <p role="status" className="text-muted-foreground">
          {t('users.loading')}
        </p>
      )}
      {list.kind === 'failed' && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{list.message}</p>
          <Button variant="outline" size="sm" onClick={reload}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {list.kind === 'loaded' && (
        <ul aria-label={t('users.title')} className="flex flex-col divide-y rounded-lg border">
          {list.users.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              isSelf={user.username === self?.username}
              timeZone={timeZone}
              provider={sso?.name ?? null}
              passwords={passwords === true}
              onChange={reload}
            />
          ))}
        </ul>
      )}
      <AddUserForm onAdded={reload} passwords={passwords !== false} />
      <BlockedSignIns reloadKey={attempt} timeZone={timeZone} />
    </>
  )
}

/** The removed users' sign-ins through the identity provider, each let in again with a click; nothing while there are none. */
function BlockedSignIns({ reloadKey, timeZone }: { reloadKey: number; timeZone: string | undefined }): ReactElement | null {
  const { t, i18n } = useTranslation()
  // A failure shows nothing: the list is there only for what it holds.
  const { state, retry } = useLoad(listBlockedSignIns, () => '', reloadKey)
  const [error, setError] = useState<string | null>(null)
  const [letting, setLetting] = useState<number | null>(null)
  if (state.kind !== 'loaded' || state.value.length === 0) {
    return null
  }
  return (
    <section aria-labelledby="blocked-title" className="flex flex-col gap-3 rounded-lg border p-4">
      <h2 id="blocked-title" className="font-medium">
        {t('users.blockedTitle')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('users.blockedIntro')}</p>
      <ul className="flex flex-col gap-2">
        {state.value.map((blocked) => (
          <li key={blocked.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1">
              {t('users.blockedOf', { username: blocked.username, when: formatDateTime(i18n.language, blocked.blocked_at, timeZone) })}
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={t('users.letInOf', { username: blocked.username })}
              disabled={letting === blocked.id}
              onClick={() => {
                setError(null)
                setLetting(blocked.id)
                unblockSignIn(blocked.id)
                  .then(retry, (failure: unknown) => {
                    setError(apiErrorMessage(failure, t('users.actionFailed')))
                  })
                  .finally(() => {
                    setLetting(null)
                  })
              }}
            >
              {t('users.letIn')}
            </Button>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

type RowMode = 'idle' | 'changing-admin' | 'resetting' | 'signing-out' | 'confirming-removal'

/** When they last came, how they sign in and how many mail accounts they have, on one line. */
function userDetails(t: TFunction, language: string, user: ListedUser, timeZone: string | undefined, provider: string | null): string {
  const ways = user.sign_in.map((way) => (way === 'password' ? t('users.signInPassword') : (provider ?? t('users.signInExternal'))))
  return [
    user.last_seen_at === null
      ? t('users.neverVisited')
      : t('users.lastVisit', { when: formatDateTime(language, user.last_seen_at, timeZone) }),
    ways.length === 0 ? t('users.noSignIn') : ways.join(', '),
    t('users.accounts', { count: user.accounts }),
  ].join(' · ')
}

function UserRow({
  user,
  isSelf,
  timeZone,
  provider,
  passwords,
  onChange,
}: {
  user: ListedUser
  isSelf: boolean
  /** The admin's time zone, for the dates. */
  timeZone: string | undefined
  /** The identity provider's name, where one is set. */
  provider: string | null
  /** Whether passwords work, so that resetting one does something. */
  passwords: boolean
  onChange: () => void
}): ReactElement {
  const { t, i18n } = useTranslation()
  const [mode, setMode] = useState<RowMode>('idle')
  const [password, setPassword] = useState('')
  const [revokeAccess, setRevokeAccess] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const adminTrigger = useRef<HTMLButtonElement>(null)
  const resetTrigger = useRef<HTMLButtonElement>(null)
  const signOutTrigger = useRef<HTMLButtonElement>(null)
  const removeTrigger = useRef<HTMLButtonElement>(null)
  /** The mode being left, so focus goes back to the button that opened it. */
  const returnFocus = useRef<RowMode | null>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const confirmAdmin = useRef<HTMLButtonElement>(null)
  const confirmSignOut = useRef<HTMLButtonElement>(null)
  const confirmRemoval = useRef<HTMLButtonElement>(null)

  // The button that was clicked is gone once the mode changes, so focus moves on by hand.
  useEffect(() => {
    if (mode === 'changing-admin') {
      confirmAdmin.current?.focus()
    } else if (mode === 'resetting') {
      passwordInput.current?.focus()
    } else if (mode === 'signing-out') {
      confirmSignOut.current?.focus()
    } else if (mode === 'confirming-removal') {
      confirmRemoval.current?.focus()
    } else if (returnFocus.current !== null) {
      const trigger = {
        idle: null,
        'changing-admin': adminTrigger,
        resetting: resetTrigger,
        'signing-out': signOutTrigger,
        'confirming-removal': removeTrigger,
      }[returnFocus.current]
      returnFocus.current = null
      trigger?.current?.focus()
    }
  }, [mode])

  function enter(next: RowMode): void {
    if (next === 'idle') {
      returnFocus.current = mode
    }
    setMode(next)
    setPassword('')
    setRevokeAccess(true)
    setError(null)
    setNotice(null)
  }

  /** `pending` stays set after success when `done` replaces the row, so nothing is sent twice. */
  async function run(
    action: () => Promise<unknown>,
    done: () => void,
    { keepPending = false } = {},
  ): Promise<void> {
    setPending(true)
    setError(null)
    try {
      await action()
      done()
      if (!keepPending) {
        setPending(false)
      }
    } catch (failure) {
      setError(userErrorMessage(t, failure, t('users.actionFailed')))
      setPending(false)
    }
  }

  function reset(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault()
    void run(
      () => resetPassword(user.id, password, revokeAccess),
      () => {
        enter('idle')
        setNotice(t('users.passwordReset'))
      },
    )
  }

  const errorId = `user-${String(user.id)}-error`
  return (
    <li className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{user.username}</span>
        {user.is_admin && <span className="text-sm text-muted-foreground">{t('users.admin')}</span>}
        {isSelf && <span className="text-sm text-muted-foreground">{t('users.you')}</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          {mode === 'idle' && !isSelf && (
            <>
              <Button
                ref={adminTrigger}
                variant="outline"
                size="sm"
                aria-label={t(user.is_admin ? 'users.takeAdminFrom' : 'users.giveAdminTo', { username: user.username })}
                onClick={() => {
                  enter('changing-admin')
                }}
              >
                {t(user.is_admin ? 'users.takeAdmin' : 'users.giveAdmin')}
              </Button>
              {passwords && (
                <Button
                  ref={resetTrigger}
                  variant="outline"
                  size="sm"
                  aria-label={t('users.resetPasswordOf', { username: user.username })}
                  onClick={() => {
                    enter('resetting')
                  }}
                >
                  {t('users.resetPassword')}
                </Button>
              )}
              <Button
                ref={signOutTrigger}
                variant="outline"
                size="sm"
                aria-label={t('users.signOutUser', { username: user.username })}
                onClick={() => {
                  enter('signing-out')
                }}
              >
                {t('users.signOut')}
              </Button>
              <Button
                ref={removeTrigger}
                variant="outline"
                size="sm"
                aria-label={t('users.removeUser', { username: user.username })}
                onClick={() => {
                  enter('confirming-removal')
                }}
              >
                {t('users.remove')}
              </Button>
            </>
          )}
        </span>
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">{userDetails(t, i18n.language, user, timeZone, provider)}</p>
      {mode === 'changing-admin' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">
            {t(user.is_admin ? 'users.confirmTakeAdmin' : 'users.confirmGiveAdmin', { username: user.username })}
          </p>
          <Button
            ref={confirmAdmin}
            size="sm"
            disabled={pending}
            onClick={() => {
              void run(
                () => changeAdmin(user.id, !user.is_admin),
                () => {
                  enter('idle')
                  setNotice(t(user.is_admin ? 'users.adminTaken' : 'users.adminGiven'))
                  onChange()
                },
              )
            }}
          >
            {t(user.is_admin ? 'users.takeAdmin' : 'users.giveAdmin')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              enter('idle')
            }}
          >
            {t('users.cancel')}
          </Button>
        </div>
      )}
      {mode === 'resetting' && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={reset}>
          <label htmlFor={`user-${String(user.id)}-password`} className="text-sm font-medium">
            {t('users.newPasswordFor', { username: user.username })}
          </label>
          <Input
            ref={passwordInput}
            id={`user-${String(user.id)}-password`}
            type="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            maxLength={MAX_PASSWORD_LENGTH}
            className="max-w-xs"
            value={password}
            aria-invalid={error !== null}
            aria-describedby={error === null ? undefined : errorId}
            onChange={(event) => {
              setPassword(event.target.value)
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={revokeAccess}
              onChange={(event) => {
                setRevokeAccess(event.target.checked)
              }}
            />
            {t('users.revokeAccess')}
          </label>
          <Button type="submit" size="sm" disabled={pending}>
            {t('users.save')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              enter('idle')
            }}
          >
            {t('users.cancel')}
          </Button>
        </form>
      )}
      {mode === 'signing-out' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{t('users.confirmSignOut', { username: user.username })}</p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={revokeAccess}
              onChange={(event) => {
                setRevokeAccess(event.target.checked)
              }}
            />
            {t('users.revokeAccess')}
          </label>
          <Button
            ref={confirmSignOut}
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() => {
              void run(
                () => signOutUser(user.id, revokeAccess),
                () => {
                  enter('idle')
                  setNotice(t('users.signedOut'))
                },
              )
            }}
          >
            {t('users.confirmSignOutButton')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              enter('idle')
            }}
          >
            {t('users.cancel')}
          </Button>
        </div>
      )}
      {mode === 'confirming-removal' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{t('users.confirmRemoval', { username: user.username })}</p>
          <Button
            ref={confirmRemoval}
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() => {
              void run(() => removeUser(user.id), onChange, { keepPending: true })
            }}
          >
            {t('users.confirmRemove')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              enter('idle')
            }}
          >
            {t('users.cancel')}
          </Button>
        </div>
      )}
      {error !== null && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice !== null && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </li>
  )
}

function AddUserForm({
  onAdded,
  passwords,
}: {
  onAdded: () => void
  passwords: boolean
}): ReactElement {
  const { t } = useTranslation()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<{ message: string; field: 'username' | 'password' | null } | null>(null)

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await createUser(username, password, isAdmin)
      setUsername('')
      setPassword('')
      setIsAdmin(false)
      onAdded()
    } catch (failure) {
      const code = failure instanceof ApiRequestError ? failure.code : undefined
      setError({
        message: userErrorMessage(t, failure, t('users.actionFailed')),
        field: code?.startsWith('username_') ? 'username' : code === 'password_length' ? 'password' : null,
      })
    } finally {
      setSubmitting(false)
    }
  }

  const invalid = (field: 'username' | 'password'): boolean => error?.field === field
  return (
    <form
      aria-labelledby="add-user-title"
      className="flex flex-col gap-3 rounded-lg border p-4"
      onSubmit={(event) => void submit(event)}
    >
      <h2 id="add-user-title" className="font-medium">
        {t('users.add')}
      </h2>
      <label htmlFor="add-user-username" className="text-sm font-medium">
        {t('login.username')}
      </label>
      <Input
        id="add-user-username"
        autoComplete="off"
        maxLength={64}
        autoCapitalize="none"
        spellCheck={false}
        required
        value={username}
        aria-invalid={invalid('username')}
        aria-describedby={invalid('username') ? 'add-user-error' : undefined}
        onChange={(event) => {
          setUsername(event.target.value)
        }}
      />
      <label htmlFor="add-user-password" className="text-sm font-medium">
        {t('login.password')}
      </label>
      <Input
        id="add-user-password"
        type="password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_LENGTH}
        value={password}
        aria-invalid={invalid('password')}
        aria-describedby={
          invalid('password') ? 'add-user-password-hint add-user-error' : 'add-user-password-hint'
        }
        onChange={(event) => {
          setPassword(event.target.value)
        }}
      />
      <p id="add-user-password-hint" className="text-sm text-muted-foreground">
        {t('users.passwordHint', { count: MIN_PASSWORD_LENGTH })}
        {!passwords && ` ${t('users.passwordsOffHint')}`}
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={isAdmin}
          onChange={(event) => {
            setIsAdmin(event.target.checked)
          }}
        />
        {t('users.makeAdmin')}
      </label>
      {error !== null && (
        <p id="add-user-error" role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      <Button type="submit" className="self-start" disabled={submitting}>
        {t('users.addButton')}
      </Button>
    </form>
  )
}
