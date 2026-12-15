import { rowActionOrder, type QuickAction, type RowAction } from '@/api/auth.ts'

import { mailAction, type ActionContext, type MailAction } from './action-registry.ts'

/** The registry's action a row action is now: the one that is possible of a pair (mark read, mark unread). */
function actionId(kind: RowAction, { actions, message, muting }: ActionContext): string {
  switch (kind) {
    case 'read':
      return actions.read?.seen === true ? 'markRead' : 'markUnread'
    case 'report_spam':
      return 'reportSpam'
    case 'mute':
      return message !== null && muting?.mutedAs(message.ref) !== undefined ? 'unmute' : 'mute'
    default:
      return kind
  }
}

/** The registry's actions a row shows of those the user `chose`: those available on it, in the quick actions' `order` (`rowActionOrder`). */
export function rowActions(chose: readonly RowAction[], order: readonly QuickAction[], context: ActionContext): MailAction[] {
  return rowActionOrder(chose, order).map((kind) => mailAction(actionId(kind, context))).filter((action) => action.available(context))
}
