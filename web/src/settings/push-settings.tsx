import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { apiErrorMessage, ApiRequestError } from '@/api/http.ts'
import { changePushDevice, getPushStatus, listPushDevices, removePushDevice, type PushDevice } from '@/api/push.ts'
import { useAuth } from '@/auth/auth-context.ts'
import { ConfirmRemoval } from '@/components/confirm-removal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { cn } from '@/lib/utils.ts'
import { READ_ON_MOUNT } from '@/mail/queries.ts'
import {
  currentSubscription,
  needsHomeScreen,
  onAndroid,
  onPushChange,
  PushError,
  pushSupported,
  rememberChoices,
  setPushWanted,
  subscribe,
  unsubscribe,
} from '@/push/push.ts'
import { runPushTest, type PushTestResult } from '@/push/push-test.ts'
import { SETTING_DEFAULTS } from '@/settings/defaults.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { EditorRow, ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

const PUSH_KEY = ['push'] as const
const STATUS_KEY = [...PUSH_KEY, 'status'] as const
const DEVICES_KEY = [...PUSH_KEY, 'devices'] as const
const SUBSCRIBED_KEY = [...PUSH_KEY, 'subscribed'] as const

/** At most, as the server keeps it (`MAX_LABEL`). */
const MAX_LABEL = 64

/** What a test shows while it runs, or how it ended. */
type TestState = { device: number; phase: 'sending' | 'queued' } | { device: number; phase: 'done'; result: PushTestResult }

/** What keeps this browser from push, before the permission is asked. */
type Blocker = 'homeScreen' | 'unsupported' | 'unavailable' | null

/**
 * Push notifications in the Notifications settings: a switch for this browser (asking the
 * permission from it, and saying what to do where it is blocked or push cannot reach it), whether
 * its notifications hide the sender and subject, a test, and the user's devices, each renamed,
 * tested or removed here. Self-contained: it reads and writes `/me/push` alone. `permission` is
 * the browser's notification permission as the page last read it (null: no Notification API);
 * `onPermission` is called once the switch may have asked it.
 */
export function PushSettings({
  permission,
  onPermission,
}: {
  permission: NotificationPermission | null
  onPermission: () => void
}): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const auth = useAuth()
  const username = auth.status === 'signed-in' ? auth.user.username : null
  const supported = pushSupported()
  const homeScreen = needsHomeScreen()
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: ({ signal }) => getPushStatus(signal), ...READ_ON_MOUNT })
  const devices = useQuery({ queryKey: DEVICES_KEY, queryFn: ({ signal }) => listPushDevices(signal), ...READ_ON_MOUNT })
  const subscribed = useQuery({
    queryKey: SUBSCRIBED_KEY,
    queryFn: async () => (await currentSubscription()) !== null,
    ...READ_ON_MOUNT,
  })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [test, setTest] = useState<TestState | null>(null)
  const testAbort = useRef<AbortController | null>(null)

  useEffect(
    () =>
      onPushChange(() => {
        void queryClient.invalidateQueries({ queryKey: PUSH_KEY })
      }),
    [queryClient],
  )
  useEffect(
    () => () => {
      testAbort.current?.abort()
    },
    [],
  )

  const current = devices.data?.find((device) => device.current)
  const on = current !== undefined && subscribed.data === true
  const blocker: Blocker = homeScreen ? 'homeScreen' : !supported ? 'unsupported' : status.data?.available === false ? 'unavailable' : null
  const blocked = permission === 'denied'

  async function refresh(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: PUSH_KEY })
  }

  async function turn(wanted: boolean): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      if (wanted) {
        const device = await subscribe()
        if (username !== null) {
          setPushWanted(username, true, { hide_content: device.hide_content, label: device.label })
        }
      } else {
        // Forgotten first: a failure half-way leaves the browser unsubscribed, never wanted again.
        if (username !== null) {
          setPushWanted(username, false)
        }
        await unsubscribe()
      }
    } catch (error) {
      // A refusal at the prompt shows as blocked, with what to do.
      if (!(error instanceof PushError && error.reason === 'denied')) {
        setFailure(switchFailure(t, error, wanted))
      }
    } finally {
      onPermission()
      setBusy(false)
      await refresh()
    }
  }

  async function hideContent(hide: boolean): Promise<void> {
    if (current === undefined) {
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const changed = await changePushDevice(current.id, { hide_content: hide })
      if (username !== null) {
        rememberChoices(username, { hide_content: changed.hide_content })
      }
      queryClient.setQueryData<PushDevice[]>(DEVICES_KEY, (all) => all?.map((each) => (each.id === changed.id ? changed : each)))
    } catch (error) {
      setFailure(apiErrorMessage(error, t('pushSettings.hideFailed')))
    } finally {
      setBusy(false)
    }
  }

  async function sendTest(device: PushDevice): Promise<void> {
    testAbort.current?.abort()
    const abort = new AbortController()
    testAbort.current = abort
    setTest({ device: device.id, phase: 'sending' })
    const result = await runPushTest(
      device,
      () => {
        setTest({ device: device.id, phase: 'queued' })
      },
      undefined,
      abort.signal,
    )
    if (!abort.signal.aborted) {
      setTest({ device: device.id, phase: 'done', result })
      await refresh()
    }
  }

  async function removed(device: PushDevice): Promise<void> {
    if (device.current) {
      if (username !== null) {
        setPushWanted(username, false)
      }
      await unsubscribe()
    } else {
      await removePushDevice(device.id)
    }
    await refresh()
  }

  const switchId = useId()
  const hideId = useId()
  const testing = test !== null && test.phase !== 'done'
  return (
    <>
      <SettingRow
        level={4}
        titleId={`${switchId}-heading`}
        title={blocker === null ? <label htmlFor={switchId}>{t('pushSettings.switch')}</label> : t('pushSettings.thisDevice')}
        description={<p id={`${switchId}-hint`}>{blocker === null ? t('pushSettings.switchHint') : t(`pushSettings.${blocker}`)}</p>}
        control={
          blocker === null && (
            <Switch
              id={switchId}
              aria-describedby={`${switchId}-hint`}
              checked={on}
              disabled={busy || devices.isPending || subscribed.isPending || status.isPending || (blocked && !on)}
              onCheckedChange={(checked) => void turn(checked)}
            />
          )
        }
      >
        {blocker === null && blocked && <BlockedHelp />}
        {blocker === null && on && (
          <>
            {onAndroid() && <p className="text-xs text-muted-foreground">{t('pushSettings.androidBattery')}</p>}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn('self-start', ROW_BUTTON)}
              disabled={testing}
              onClick={() => void sendTest(current)}
            >
              {t('pushSettings.test')}
            </Button>
          </>
        )}
        <TestStatus test={test?.device === current?.id ? test : null} device={current} />
        {failure !== null && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
      </SettingRow>
      {blocker === null && on && (
        <SettingRow
          level={4}
          titleId={`${hideId}-title`}
          title={<label htmlFor={hideId}>{t('pushSettings.hideContent')}</label>}
          description={
            <>
              <p id={`${hideId}-hint`}>{t('pushSettings.hideContentHint')}</p>
              <DefaultHint id={`${hideId}-default`} value={SETTING_DEFAULTS.hide_content ? t('settings.on') : t('settings.off')} />
            </>
          }
          control={
            <Switch
              id={hideId}
              aria-describedby={`${hideId}-hint ${hideId}-default`}
              checked={current.hide_content}
              disabled={busy}
              onCheckedChange={(checked) => void hideContent(checked)}
            />
          }
        />
      )}
      <EditorRow
        level={4}
        titleId={`${switchId}-devices`}
        title={t('pushSettings.devices.title')}
        description={<p>{t('pushSettings.devices.intro')}</p>}
        open={devices.data === undefined ? t('settings.show') : t('pushSettings.devices.count', { count: devices.data.length })}
      >
        {() => (
          <div className="flex flex-col gap-3">
            {devices.isPending && <p className="text-sm text-muted-foreground">{t('pushSettings.devices.loading')}</p>}
            {devices.isError && (
              <p role="alert" className="text-sm text-destructive">
                {apiErrorMessage(devices.error, t('pushSettings.devices.loadFailed'))}
              </p>
            )}
            {devices.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('pushSettings.devices.none')}</p>}
            {devices.data !== undefined && devices.data.length > 0 && (
              <ul aria-label={t('pushSettings.devices.title')} className="flex flex-col divide-y rounded-lg border">
                {devices.data.map((device) => (
                  <DeviceRow
                    key={device.id}
                    device={device}
                    test={test?.device === device.id ? test : null}
                    testing={testing}
                    onTest={() => void sendTest(device)}
                    onRemove={() => removed(device)}
                    onRenamed={(changed) => {
                      if (changed.current && username !== null) {
                        rememberChoices(username, { label: changed.label })
                      }
                      queryClient.setQueryData<PushDevice[]>(DEVICES_KEY, (all) => all?.map((each) => (each.id === changed.id ? changed : each)))
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </EditorRow>
    </>
  )
}

/** Where the browser keeps the site's notification permission, browser by browser. */
function BlockedHelp(): ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-sm">
      <p>{t('pushSettings.blocked')}</p>
      <ul className="list-disc pl-5 text-xs text-muted-foreground">
        <li>{t('pushSettings.blockedChromium')}</li>
        <li>{t('pushSettings.blockedFirefox')}</li>
        <li>{t('pushSettings.blockedSafari')}</li>
        <li>{t('pushSettings.blockedIos')}</li>
      </ul>
    </div>
  )
}

function DeviceRow({
  device,
  test,
  testing,
  onTest,
  onRemove,
  onRenamed,
}: {
  device: PushDevice
  test: TestState | null
  testing: boolean
  onTest: () => void
  onRemove: () => Promise<void>
  onRenamed: (device: PushDevice) => void
}): ReactElement {
  const { t, i18n } = useTranslation()
  const timeZone = useTimeZone()
  const [renaming, setRenaming] = useState(false)
  const [label, setLabel] = useState(device.label ?? '')
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const name = device.label ?? t('pushSettings.devices.unnamed')
  const at = (iso: string): string => formatDateTime(i18n.language, iso, timeZone)
  const inputId = useId()

  async function rename(): Promise<void> {
    setPending(true)
    setFailure(null)
    try {
      const trimmed = label.trim()
      onRenamed(await changePushDevice(device.id, { label: trimmed === '' ? null : trimmed }))
      setRenaming(false)
    } catch (error) {
      setFailure(apiErrorMessage(error, t('pushSettings.devices.renameFailed')))
    } finally {
      setPending(false)
    }
  }

  async function remove(): Promise<void> {
    setPending(true)
    setFailure(null)
    try {
      await onRemove()
    } catch (error) {
      if (!(error instanceof ApiRequestError && error.status === 404)) {
        setFailure(apiErrorMessage(error, t('pushSettings.devices.removeFailed')))
      }
      setPending(false)
      setConfirming(false)
    }
  }

  return (
    <li className="flex flex-col gap-2 p-3">
      {renaming ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void rename()
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            {t('pushSettings.devices.name', { device: name })}
          </label>
          <Input
            id={inputId}
            value={label}
            maxLength={MAX_LABEL}
            ref={(input) => {
              input?.focus()
            }}
            className="h-8 min-w-0 flex-1 basis-40"
            onChange={(event) => {
              setLabel(event.target.value)
            }}
          />
          <Button type="submit" size="sm" disabled={pending}>
            {t('pushSettings.devices.save')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setRenaming(false)
              setLabel(device.label ?? '')
            }}
          >
            {t('pushSettings.devices.cancel')}
          </Button>
        </form>
      ) : (
        <p className="text-sm font-medium break-words">
          {name}
          {device.current && (
            <span className="ml-2 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs text-accent-soft-foreground">
              {t('pushSettings.devices.thisDevice')}
            </span>
          )}
        </p>
      )}
      <ul className="flex flex-col gap-0.5 text-xs break-words text-muted-foreground">
        <li>{t(`pushSettings.devices.service.${device.service}`)}</li>
        {!device.signed_in && <li>{t('pushSettings.devices.signedOut')}</li>}
        {device.hide_content && <li>{t('pushSettings.devices.hidden')}</li>}
        <li>{device.last_ok_at === null ? t('pushSettings.devices.neverOk') : t('pushSettings.devices.lastOk', { when: at(device.last_ok_at) })}</li>
        {device.last_error !== null && device.last_error_at !== null && (
          <li className="text-destructive">
            {t('pushSettings.devices.lastError', { when: at(device.last_error_at), reason: pushErrorText(t, device.last_error) })}
          </li>
        )}
      </ul>
      {confirming ? (
        <ConfirmRemoval
          question={t('pushSettings.devices.confirmRemove', { device: name })}
          confirmLabel={t('pushSettings.devices.remove')}
          cancelLabel={t('pushSettings.devices.cancel')}
          pending={pending}
          onConfirm={() => void remove()}
          onCancel={() => {
            setConfirming(false)
          }}
        />
      ) : (
        !renaming && (
          <div className="flex flex-wrap gap-2">
            {!device.current && device.signed_in && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={t('pushSettings.testNamed', { device: name })}
                disabled={testing}
                onClick={onTest}
              >
                {t('pushSettings.test')}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t('pushSettings.devices.renameNamed', { device: name })}
              onClick={() => {
                setFailure(null)
                setRenaming(true)
              }}
            >
              {t('pushSettings.devices.rename')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t('pushSettings.devices.removeNamed', { device: name })}
              onClick={() => {
                setFailure(null)
                setConfirming(true)
              }}
            >
              {t('pushSettings.devices.remove')}
            </Button>
          </div>
        )
      )}
      {!device.current && <TestStatus test={test} device={device} />}
      {failure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </li>
  )
}

/** A test's progress or outcome, announced as it changes. */
function TestStatus({ test, device }: { test: TestState | null; device: PushDevice | undefined }): ReactElement {
  const { t } = useTranslation()
  const text = test === null ? '' : testText(t, test, device?.label ?? t('pushSettings.devices.unnamed'))
  const failed = test?.phase === 'done' && test.result.step !== 'sent' && test.result.step !== 'unconfirmed'
  return (
    // A live region that is there before its text, so the change is announced; no role, so it
    // stays out of the page's status lookups while empty.
    <p aria-live="polite" className={failed ? 'text-sm text-destructive empty:hidden' : 'text-sm empty:hidden'}>
      {text}
    </p>
  )
}

function testText(t: TFunction, test: TestState, device: string): string {
  if (test.phase !== 'done') {
    return t(`pushSettings.testing.${test.phase}`)
  }
  const result = test.result
  switch (result.step) {
    case 'permission':
      return t('pushSettings.testing.permission')
    case 'service_worker':
      return t('pushSettings.testing.serviceWorker')
    case 'subscription':
      return t('pushSettings.testing.subscription')
    case 'server':
      return t('pushSettings.testing.server', { reason: serverText(t, result.error) })
    case 'push_service':
      return t('pushSettings.testing.pushService', { reason: pushErrorText(t, result.code) })
    case 'sent':
      return t('pushSettings.testing.sent', { device })
    case 'unconfirmed':
      return t('pushSettings.testing.unconfirmed')
  }
}

/** The server's refusal of a test, in the page's language where it is one of push's. */
function serverText(t: TFunction, error: unknown): string {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'push_test_limited':
        return t('pushSettings.testing.limited')
      case 'push_device_signed_out':
        return t('pushSettings.testing.signedOut')
      case 'push_device_not_found':
        return t('pushSettings.testing.notFound')
      case 'secrets_key_missing':
        return t('pushSettings.unavailable')
    }
  }
  return apiErrorMessage(error, t('pushSettings.testing.failed'))
}

/** A push service's refusal as the device's record names it (`last_error`), in words. */
function pushErrorText(t: TFunction, code: string): string {
  const http = /^http_(\d{3})$/.exec(code)
  if (http !== null) {
    const status = Number(http[1])
    if (status === 404 || status === 410) {
      return t('pushSettings.errors.gone')
    }
    if (status === 401 || status === 403) {
      return t('pushSettings.errors.refusedKey', { status })
    }
    if (status === 429) {
      return t('pushSettings.errors.busy', { status })
    }
    if (status >= 500) {
      return t('pushSettings.errors.serviceFailed', { status })
    }
    return t('pushSettings.errors.refused', { status })
  }
  switch (code) {
    case 'gone':
    case 'timeout':
    case 'redirect':
    case 'address':
    case 'unresolved':
    case 'failed':
      return t(`pushSettings.errors.${code}`)
    case 'too_large':
      return t('pushSettings.errors.tooLarge')
    case 'service_unknown':
      return t('pushSettings.errors.serviceUnknown')
    default:
      return t('pushSettings.errors.other', { code })
  }
}

/** Why the switch did not turn push on or off. */
function switchFailure(t: TFunction, error: unknown, wanted: boolean): string {
  if (error instanceof PushError) {
    switch (error.reason) {
      case 'denied':
        return t('pushSettings.blocked')
      case 'unsupported':
        return t('pushSettings.unsupported')
      case 'unavailable':
        return t('pushSettings.unavailable')
      case 'no_service_worker':
        return t('pushSettings.noServiceWorker')
    }
  }
  if (error instanceof DOMException) {
    return t('pushSettings.subscribeFailed')
  }
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'push_service_unknown':
        return t('pushSettings.refusedService')
      case 'push_endpoint_invalid':
      case 'push_endpoint_private':
      case 'push_keys_invalid':
        return t('pushSettings.refusedSubscription')
      case 'too_many_push_devices':
        return t('pushSettings.tooMany')
      case 'secrets_key_missing':
        return t('pushSettings.unavailable')
    }
  }
  return apiErrorMessage(error, t(wanted ? 'pushSettings.onFailed' : 'pushSettings.offFailed'))
}
