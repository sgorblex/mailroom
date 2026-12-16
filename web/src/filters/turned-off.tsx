import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'

import type { RuleSet } from '@/api/filters.ts'

import { FILTERS_NS } from './i18n.ts'

/** The reasons the app turns a rule set off that the web words itself; any other shows the server's text. */
const KNOWN = ['no_chosen_folders', 'move_target_removed', 'in_both_accounts', 'copied_not_removed'] as const
type Known = (typeof KNOWN)[number]

function isKnown(code: string): code is Known {
  return (KNOWN as readonly string[]).includes(code)
}

/** `disabled_reason` (`<code>: <message>`) split into its code and the server's message. */
function parseTurnedOff(reason: string): { code: string; message: string } {
  const colon = reason.indexOf(':')
  return colon === -1
    ? { code: reason.trim(), message: '' }
    : { code: reason.slice(0, colon).trim(), message: reason.slice(colon + 1).trim() }
}

/**
 * Why the app turned the rule set off, while it is still off: in place of a plain "disabled", so it
 * does not look as if the user had turned it off. Nothing when the user did, or it is on.
 */
export function TurnedOffNotice({ ruleSet }: { ruleSet: Pick<RuleSet, 'enabled' | 'disabled_reason'> }): ReactElement | null {
  const { t } = useTranslation(FILTERS_NS)
  if (ruleSet.enabled || ruleSet.disabled_reason === null) {
    return null
  }
  const { code, message } = parseTurnedOff(ruleSet.disabled_reason)
  const why = isKnown(code) ? t(`filters.ruleSet.turnedOff.${code}`) : message
  return (
    <p className="flex items-start gap-1 text-sm text-warning">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        {t('filters.ruleSet.turnedOff.title')} {why}
      </span>
    </p>
  )
}
