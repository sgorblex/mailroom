import { useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'

import { handledOrder, listAccounts, planHandledOrder, saveHandledOrder, type Account, type HandledOrder } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import { accountErrorMessage } from '@/accounts/messages.ts'
import { HANDLED_NAMES, readHandled, writeHandled, type HandledMark } from '@/accounts/handled.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { ROW_BUTTON, SettingRow } from '@/settings/setting-row.tsx'

/** The user's list of Handled marks: each account following it keeps the first its server can keep. */
export function HandledOrderSetting(): ReactElement {
  const { t } = useTranslation()
  const [kept, setKept] = useState<HandledOrder | null>(null)
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    handledOrder(controller.signal).then(setKept, () => {
      if (!controller.signal.aborted) {
        setFailed(true)
      }
    })
    return () => {
      controller.abort()
    }
  }, [])

  function close(): void {
    setEditing(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  const order = kept?.order.map(readHandled)
  return (
    <SettingRow
      titleId="handled-order-title"
      title={t('settings.sections.handled-order.title')}
      description={
        <>
          <p>{t('accounts.handledOrder.intro')}</p>
          {order !== undefined && <p>{order.map((mark) => markName(t, mark)).join(' → ')}</p>}
          {failed && <p className="text-destructive">{t('accounts.handledOrder.loadFailed')}</p>}
          <DefaultHint value={DEFAULT_ORDER.map((mark) => markName(t, mark)).join(' → ')} />
        </>
      }
      control={
        <Button
          ref={trigger}
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          disabled={order === undefined}
          aria-expanded={editing}
          onClick={() => {
            setEditing(!editing)
          }}
        >
          {t('accounts.handledOrder.change')}
        </Button>
      }
    >
      {editing && order !== undefined && (
        <OrderForm
          initial={order}
          onCancel={close}
          onSaved={(saved) => {
            setKept(saved)
            close()
          }}
        />
      )}
    </SettingRow>
  )
}

const DEFAULT_ORDER: readonly HandledMark[] = [
  { kind: 'keyword', name: HANDLED_NAMES.keyword },
  { kind: 'label', name: HANDLED_NAMES.label },
  { kind: 'star', name: '' },
]

function markName(t: TFunction, mark: HandledMark): string {
  return mark.kind === 'star' ? t('accounts.handled.kinds.star') : `${t(`accounts.handled.kinds.${mark.kind}`)} ${mark.name}`
}

function OrderForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial: HandledMark[]
  onCancel: () => void
  onSaved: (saved: HandledOrder) => void
}): ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  /** To name the accounts a save changes. */
  const [accounts, setAccounts] = useState<Account[]>([])
  const prefix = useId()
  const [order, setOrder] = useState(initial)
  /** What saving the order as shown changes: what a save confirms. */
  const [plan, setPlan] = useState<HandledOrder | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const texts = order.map((mark) => writeHandled({ ...mark, name: mark.name.trim() }))
  const planned = plan !== null && plan.order.join('\n') === texts.join('\n')

  useEffect(() => {
    const controller = new AbortController()
    listAccounts(controller.signal).then(setAccounts, () => undefined)
    return () => {
      controller.abort()
    }
  }, [])

  const accountName = (id: number): string => accounts.find((account) => account.id === id)?.display_name ?? t('accounts.unknown')

  function move(from: number, to: number): void {
    const next = [...order]
    const [moved] = next.splice(from, 1)
    if (moved !== undefined && to >= 0 && to < order.length) {
      next.splice(to, 0, moved)
      setOrder(next)
      setError(null)
    }
  }

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      if (!planned) {
        const next = await planHandledOrder(texts)
        if (next.accounts.length > 0 || next.rule_sets.length > 0) {
          // Shown first; the next press saves it.
          setPlan(next)
          setSaving(false)
          return
        }
      }
      const saved = await saveHandledOrder(
        texts,
        planned ? plan.rule_sets.map((ruleSet) => ruleSet.id) : [],
      )
      // Every account following the list may keep Handled as something else now.
      void queryClient.invalidateQueries()
      onSaved(saved)
    } catch (failure) {
      setSaving(false)
      if (failure instanceof ApiRequestError && failure.code === 'handled_rule_sets') {
        setPlan(await planHandledOrder(texts).catch(() => null))
      }
      setError(
        failure instanceof ApiRequestError && failure.code === 'invalid_argument'
          ? t('accountErrors.handledInvalid')
          : accountErrorMessage(t, failure, t('accounts.handledOrder.saveFailed')),
      )
    }
  }

  const id = (field: string): string => `${prefix}-${field}`
  return (
    <form aria-labelledby={id('title')} className="flex flex-col gap-3 rounded-lg border p-3 text-sm" onSubmit={(event) => void submit(event)}>
      <h2 id={id('title')} className="font-medium">
        {t('accounts.handledOrder.formTitle')}
      </h2>
      <p className="text-muted-foreground">{t('accounts.handledOrder.formIntro')}</p>
      <ol className="flex flex-col gap-2">
        {order.map((mark, at) => {
          const kind = t(`accounts.handled.kinds.${mark.kind}`)
          return (
            <li key={mark.kind} className="flex flex-wrap items-center gap-2">
              <span className="w-6 text-muted-foreground">{at + 1}.</span>
              <span className="w-28">{kind}</span>
              {mark.kind !== 'star' && (
                <Input
                  aria-label={t(mark.kind === 'keyword' ? 'accounts.handled.keywordName' : 'accounts.handled.labelName')}
                  required
                  maxLength={64}
                  className="max-w-48"
                  value={mark.name}
                  onChange={(event) => {
                    setOrder(order.map((each) => (each.kind === mark.kind ? { ...each, name: event.target.value } : each)))
                    setError(null)
                  }}
                />
              )}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('accounts.handledOrder.up', { kind })}
                // Not `disabled`, which would drop the focus of who just moved it to the end.
                aria-disabled={at === 0}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  move(at, at - 1)
                }}
              >
                <ArrowUp aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('accounts.handledOrder.down', { kind })}
                aria-disabled={at === order.length - 1}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  move(at, at + 1)
                }}
              >
                <ArrowDown aria-hidden />
              </Button>
            </li>
          )
        })}
      </ol>
      {planned && (
        <div role="status" className="flex flex-col gap-1">
          {plan.accounts.length > 0 && (
            <>
              <p>{t('accounts.handledOrder.accounts')}</p>
              <ul className="list-disc pl-5">
                {plan.accounts.map((each) => (
                  <li key={each.account_id}>
                    {each.next === null
                      ? t('accounts.handledOrder.unreachable', { account: accountName(each.account_id), mark: markName(t, readHandled(each.mark)) })
                      : t('accounts.handledOrder.changes', {
                          account: accountName(each.account_id),
                          mark: markName(t, readHandled(each.mark)),
                          next: markName(t, readHandled(each.next)),
                        })}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.rule_sets.length > 0 && (
            <>
              <p>{t('accounts.handled.ruleSets')}</p>
              <ul className="list-disc pl-5">
                {plan.rule_sets.map((ruleSet) => (
                  <li key={ruleSet.id}>
                    {ruleSet.account_id === 'all' ? t('accounts.handled.ruleSetsAll', { name: ruleSet.name }) : ruleSet.name}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {error !== null && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {t('accounts.handled.save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('accounts.cancel')}
        </Button>
      </div>
    </form>
  )
}
