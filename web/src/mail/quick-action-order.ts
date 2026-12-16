import type { QuickAction } from '@/api/auth.ts'

import type { MailAction } from './action-registry.ts'

/** The registry's actions each choice stands for: both of a pair, of which one or the other (or, on every matching message, both) is listed. */
const IDS: Record<QuickAction, readonly string[]> = {
  unsubscribe: ['unsubscribe'],
  archive: ['archive'],
  trash: ['trash'],
  star: ['star', 'unstar'],
  read: ['markRead', 'markUnread'],
  move: ['move'],
  move_to_account: ['moveToAccount'],
  report_spam: ['reportSpam'],
  handled: ['handled', 'unmarkHandled'],
  snooze: ['snooze'],
  mute: ['mute', 'unmute'],
  tag: ['tag'],
}

/** The registry's ids of the quick actions, in the user's `order`. */
export function quickActionIds(order: readonly QuickAction[]): string[] {
  return order.flatMap((action) => IDS[action])
}

/** Whether `action` is one of the quick actions, which the user puts in order. */
export function isQuickAction(action: MailAction): boolean {
  return Object.values(IDS).some((ids) => ids.includes(action.id))
}

/** `actions` in the order of `ids`; one `ids` lacks comes last. */
export function inOrder(actions: readonly MailAction[], ids: readonly string[]): MailAction[] {
  const rank = (action: MailAction): number => {
    const at = ids.indexOf(action.id)
    return at === -1 ? ids.length : at
  }
  return [...actions].sort((one, other) => rank(one) - rank(other))
}
