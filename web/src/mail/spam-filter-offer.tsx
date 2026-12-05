import { useContext, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { AccountsContext, useAccountName } from '@/accounts/accounts-context.ts'
import {
  addFilter,
  addRuleSet,
  changeFilter,
  changeRuleSet,
  getRuleSet,
  listRuleSets,
  removeFilter,
  reorderFilters,
  setRunFilters,
  type FilterBrief,
  type RuleSet,
  type RuleSetListed,
} from '@/api/filters.ts'
import { Button } from '@/components/ui/button.tsx'
import { useRuleSetsChanged } from '@/filters/queries.ts'

import { useFiltersOffered } from './filter-draft.ts'
import { MAIL_NS } from './i18n.ts'
import { useTriage, type SpamOffer } from './triage-context.ts'

/** Most addresses the spam filter holds (the filter engine's `from_is_any`). */
const MAX_SENDERS = 2000

/**
 * The senders an enabled filter sends to Junk, when that is all it does: the spam filter
 * (`from_is_any`), or one this offer added before it kept one filter (`from_is`); `undefined` for
 * any other filter.
 */
function spamSenders(filter: Pick<FilterBrief, 'enabled' | 'spec'>): string[] | undefined {
  const { criterion, action } = filter.spec as { criterion?: unknown; action?: unknown }
  if (!filter.enabled || !isLeaf(action) || action.type !== 'junk' || (action.args?.['folder'] ?? null) !== null) {
    return undefined
  }
  if (!isLeaf(criterion)) {
    return undefined
  }
  const args = criterion.args ?? {}
  if (criterion.type === 'from_is' && typeof args['addr'] === 'string') {
    return [args['addr']]
  }
  const addrs = args['addrs']
  if (criterion.type === 'from_is_any' && Array.isArray(addrs) && addrs.every((addr) => typeof addr === 'string')) {
    return addrs
  }
  return undefined
}

/** Whether a filter's criterion is a list of senders (`from_is_any`). */
function listsSenders(filter: Pick<FilterBrief, 'spec'>): boolean {
  const criterion = filter.spec['criterion']
  return isLeaf(criterion) && criterion.type === 'from_is_any'
}

function isLeaf(node: unknown): node is { type: string; args?: Record<string, unknown> } {
  return typeof node === 'object' && node !== null && typeof (node as { type?: unknown }).type === 'string'
}

/** Addresses once each, in any case, in the order first given. */
function distinct(addresses: string[]): string[] {
  const seen = new Set<string>()
  return addresses.filter((address) => {
    const key = address.toLowerCase()
    return !seen.has(key) && Boolean(seen.add(key))
  })
}

/**
 * The rule set of the account's inbox a spam filter goes to: one acting on new mail, an enabled
 * one first, else a scheduled one; `undefined` when there is none (a manual one never runs by itself).
 */
function inboxRuleSet<T extends RuleSet>(ruleSets: T[]): T | undefined {
  const inbox = ruleSets.filter(
    (ruleSet) => ruleSet.folder.length === 1 && ruleSet.folder[0]?.toUpperCase() === 'INBOX' && ruleSet.trigger !== 'manual',
  )
  const rank = (ruleSet: RuleSet): number => (ruleSet.trigger === 'automatic' ? 0 : 2) + (ruleSet.enabled ? 0 : 1)
  return [...inbox].sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * After a report of spam from one sender, where the instance runs filters: offers a filter moving
 * their mail to Junk, never adding it unasked. Once added, says whether its rule set and the
 * account's Run filters are on, each with a button to turn it on: neither is turned on unasked.
 */
export function SpamFilterOffer(): ReactElement | null {
  const { spamOffer, dismissSpamOffer } = useTriage()
  if (!useFiltersOffered() || spamOffer === null) {
    return null
  }
  return (
    <Offer key={`${String(spamOffer.account)} ${spamOffer.address}`} offer={spamOffer} onClose={dismissSpamOffer} />
  )
}

/** The spam filter holds `MAX_SENDERS` already. */
class SpamFilterFull extends Error {}

/** The spam filter's spec: these senders' mail to Junk. */
function spamSpec(senders: string[]): { criterion: { type: string; args: { addrs: string[] } }; action: { type: string } } {
  return { criterion: { type: 'from_is_any', args: { addrs: senders } }, action: { type: 'junk' } }
}

function Offer({ offer, onClose }: { offer: SpamOffer; onClose: () => void }): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const ruleSetsChanged = useRuleSetsChanged()
  const accounts = useContext(AccountsContext)
  const accountName = useAccountName()
  const [ruleSet, setRuleSet] = useState<RuleSet | null>(null)
  const [runFilters, setRunFiltersState] = useState(
    accounts?.find((account) => account.id === offer.account)?.run_filters === true,
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A rule set made here before adding the filter failed: the next try adds to it.
  const made = useRef<RuleSet | null>(null)
  const added = useRef<HTMLParagraphElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const { address } = offer

  // The button pressed is gone: focus goes to what replaced it.
  const addedTo = ruleSet?.id
  useEffect(() => {
    if (addedTo !== undefined) {
      added.current?.focus()
    }
  }, [addedTo])

  async function act(work: () => Promise<void>, failure: string): Promise<void> {
    if (pending) {
      return
    }
    setPending(true)
    setError(null)
    try {
      await work()
    } catch (caught) {
      setError(caught instanceof SpamFilterFull ? t('spamOffer.full', { max: MAX_SENDERS.toLocaleString(i18n.language) }) : failure)
    } finally {
      setPending(false)
    }
  }

  async function addSpamFilter(): Promise<void> {
    const listed: RuleSetListed | undefined = made.current === null ? inboxRuleSet(await listRuleSets(offer.account)) : undefined
    if (listed?.filters.some((filter) => spamSenders(filter) !== undefined) === true) {
      await addToSpamFilter(listed)
      return
    }
    let target: RuleSet | undefined = made.current ?? listed
    if (target === undefined) {
      target = await addRuleSet(offer.account, {
        name: t('spamOffer.newRuleSet'),
        folder: ['INBOX'],
        trigger: 'automatic',
        interval_minutes: null,
        marker: 'none',
        enabled: false,
      })
      made.current = target
    }
    await addFilter(target.id, { name: t('spamOffer.filterName'), enabled: true, spec: spamSpec([address]) })
    ruleSetsChanged()
    setRuleSet(target)
  }

  /**
   * Adds the sender to the rule set's spam filter, keeping one: the first `from_is_any` one, else
   * the first per-sender one, becomes the list, and the per-sender ones (`from_is`) are merged into
   * it and removed; another list of senders the user made stays as it is. The list takes the place
   * of the earliest of them, so no sender is junked later than before.
   */
  async function addToSpamFilter(target: RuleSet): Promise<void> {
    const { filters } = await getRuleSet(target.id)
    const spam = filters.flatMap((filter) => {
      const senders = spamSenders(filter)
      return senders === undefined ? [] : [{ filter, senders }]
    })
    const kept = spam.find(({ filter }) => listsSenders(filter)) ?? spam[0]
    if (kept === undefined) {
      await addFilter(target.id, { name: t('spamOffer.filterName'), enabled: true, spec: spamSpec([address]) })
    } else {
      const merged = spam.filter(({ filter }) => filter.id !== kept.filter.id && !listsSenders(filter))
      const senders = distinct([...kept.senders, ...merged.flatMap(({ senders }) => senders), address])
      if (senders.length > MAX_SENDERS) {
        throw new SpamFilterFull()
      }
      const listed = listsSenders(kept.filter)
      await changeFilter(kept.filter.id, {
        ...(listed ? {} : { name: t('spamOffer.filterName') }),
        spec: spamSpec(senders),
      })
      for (const { filter } of merged) {
        await removeFilter(filter.id)
      }
      const gone = new Set(merged.map(({ filter }) => filter.id))
      const first = merged[0]?.filter
      if (first !== undefined && first.position < kept.filter.position) {
        const order = filters.filter((filter) => filter.id !== kept.filter.id && !gone.has(filter.id)).map((filter) => filter.id)
        const before = filters.filter((filter) => filter.position < first.position && !gone.has(filter.id) && filter.id !== kept.filter.id).length
        order.splice(before, 0, kept.filter.id)
        await reorderFilters(target.id, order)
      }
    }
    ruleSetsChanged()
    setRuleSet(target)
  }

  return (
    <section aria-label={t('spamOffer.label')} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      {ruleSet === null ? (
        <>
          <p className="font-medium break-words">{t('spamOffer.question', { address })}</p>
          <p className="text-muted-foreground">{t('spamOffer.explain')}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={() => void act(addSpamFilter, t('spamOffer.addFailed'))}>
              {t('spamOffer.add')}
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t('spamOffer.noThanks')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p ref={added} tabIndex={-1} className="font-medium break-words outline-none">
            {t('spamOffer.added', { address, ruleSet: ruleSet.name })}
          </p>
          {!ruleSet.enabled && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-muted-foreground">{t('spamOffer.ruleSetOff', { ruleSet: ruleSet.name })}</p>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  void act(async () => {
                    setRuleSet(await changeRuleSet(ruleSet.id, { enabled: true }))
                    ruleSetsChanged()
                    close.current?.focus()
                  }, t('spamOffer.turnOnFailed'))
                }
              >
                {t('spamOffer.turnOnRuleSet')}
              </Button>
            </div>
          )}
          {!runFilters && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-muted-foreground">{t('spamOffer.runFiltersOff', { account: accountName(offer.account) })}</p>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  void act(async () => {
                    setRunFiltersState(await setRunFilters(offer.account, true))
                    close.current?.focus()
                  }, t('spamOffer.turnOnFailed'))
                }
              >
                {t('spamOffer.turnOnRunFilters')}
              </Button>
            </div>
          )}
          {ruleSet.enabled && runFilters && <p className="text-muted-foreground">{t('spamOffer.active', { address })}</p>}
          <div>
            <Button ref={close} size="sm" variant="ghost" onClick={onClose}>
              {t('spamOffer.close')}
            </Button>
          </div>
        </>
      )}
      {error !== null && <p role="alert">{error}</p>}
    </section>
  )
}
