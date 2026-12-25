import { expect, it } from 'vitest'

import { appearanceSchema, QUICK_ACTIONS, withEveryQuickAction } from '@/api/auth.ts'

import { MAIL_ACTIONS } from './action-registry.ts'
import { inOrder, isQuickAction, quickActionIds } from './quick-action-order.ts'

const triage = MAIL_ACTIONS.filter((action) => action.group === 'triage')
const ids = (actions: readonly { id: string }[]): string[] => actions.map((action) => action.id)

it('names every triage action once, so none is without its place in the order', () => {
  const named = quickActionIds(QUICK_ACTIONS)
  expect(new Set(named).size).toBe(named.length)
  expect(ids(triage).every((id) => named.includes(id))).toBe(true)
})

it('takes in Snooze and Mute, and leaves the answers and the other forms of the message out', () => {
  expect(ids(MAIL_ACTIONS.filter(isQuickAction)).sort()).toEqual(quickActionIds(QUICK_ACTIONS).sort())
  for (const id of ['reply', 'forward', 'print', 'filterLike', 'compose']) {
    expect(MAIL_ACTIONS.some((action) => action.id === id && isQuickAction(action))).toBe(false)
  }
})

it("puts the actions in the user's order, a pair together", () => {
  const order = quickActionIds(['mute', 'handled', 'read', ...QUICK_ACTIONS.filter((each) => !['mute', 'handled', 'read'].includes(each))])
  expect(ids(inOrder(MAIL_ACTIONS.filter(isQuickAction), order)).slice(0, 7)).toEqual([
    'mute',
    'unmute',
    'handled',
    'unmarkHandled',
    'markRead',
    'markUnread',
    'unsubscribe',
  ])
})

it('puts an action a saved order lacks where the default order has it', () => {
  // Saved before Unsubscribe came, first in the default order.
  expect(withEveryQuickAction(['trash', 'archive', 'star', 'read', 'move', 'report_spam', 'handled', 'snooze', 'mute'])).toEqual([
    'unsubscribe',
    'trash',
    'archive',
    'star',
    'read',
    'move',
    'report_spam',
    'handled',
    'snooze',
    'mute',
    'tag',
  ])
  // After the one before it there, wherever the user put that one.
  expect(withEveryQuickAction(['mute', 'unsubscribe', 'handled'])).toEqual(['mute', 'tag', 'unsubscribe', 'archive', 'trash', 'star', 'read', 'move', 'report_spam', 'handled', 'snooze'])
  expect(appearanceSchema.parse({ quick_actions: ['star', 'star'] }).quick_actions).toHaveLength(QUICK_ACTIONS.length)
})

it('keeps a saved order that names an action there is no more, without it', () => {
  const saved = ['tag', 'mute', 'move_to_account', 'snooze', 'handled', 'report_spam', 'move', 'read', 'star', 'trash', 'archive', 'unsubscribe']
  expect(appearanceSchema.parse({ quick_actions: saved }).quick_actions).toEqual(saved.filter((action) => action !== 'move_to_account'))
})
