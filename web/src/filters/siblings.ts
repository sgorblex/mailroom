import { ALL_ACCOUNTS, listRuleSets, type RuleSet, type RuleSetListed } from '@/api/filters.ts'

import { isInbox } from './describe.ts'

/**
 * What `RuleSetSiblings` lists `ruleSet` among: the owner's rule sets, and on an account's INBOX
 * those for all accounts too. Read with the rule set, so that the list shows with its page rather
 * than pushing it down after; `null` when it cannot be read, the page working without it.
 */
export async function loadSiblings(ruleSet: RuleSet, signal: AbortSignal): Promise<RuleSetListed[] | null> {
  const owner = ruleSet.account_id
  try {
    const lists = await Promise.all([
      listRuleSets(owner, signal),
      ...(owner !== ALL_ACCOUNTS && isInbox(ruleSet.folder) ? [listRuleSets(ALL_ACCOUNTS, signal)] : []),
    ])
    return lists.flat()
  } catch {
    return null
  }
}
