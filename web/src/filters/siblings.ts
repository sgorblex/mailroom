import { ALL_ACCOUNTS, listRuleSets, onChosenFolders, type RuleSet, type RuleSetListed } from '@/api/filters.ts'

import { isInbox } from './describe.ts'

/**
 * What `RuleSetSiblings` lists `ruleSet` among: the owner's rule sets, and for an account's rule
 * set those for all accounts too (on another folder than INBOX, those on chosen folders only).
 * Read with the rule set, so that the list shows with its page rather than pushing it down after;
 * `null` when it cannot be read, the page working without it. One on chosen folders has none.
 */
export async function loadSiblings(ruleSet: RuleSet, signal: AbortSignal): Promise<RuleSetListed[] | null> {
  const owner = ruleSet.account_id
  if (onChosenFolders(ruleSet)) {
    return []
  }
  try {
    const [own, every] = await Promise.all([
      listRuleSets(owner, signal),
      owner === ALL_ACCOUNTS ? Promise.resolve([]) : listRuleSets(ALL_ACCOUNTS, signal),
    ])
    // Of those for all accounts, only ones on chosen folders may share a folder but INBOX.
    return [...own, ...(isInbox(ruleSet.folder) ? every : every.filter(onChosenFolders))]
  } catch {
    return null
  }
}
