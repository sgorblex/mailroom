import { expect, it } from 'vitest'

import { QUICK_ACTIONS } from '@/api/auth.ts'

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
    'archive',
  ])
})
