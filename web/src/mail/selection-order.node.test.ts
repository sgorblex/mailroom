import { expect, it } from 'vitest'

import { SELECTION_ACTIONS } from '@/api/auth.ts'

import { MAIL_ACTIONS } from './action-registry.ts'
import { inOrder, selectionActionIds } from './selection-order.ts'

const triage = MAIL_ACTIONS.filter((action) => action.group === 'triage')
const ids = (actions: typeof triage): string[] => actions.map((action) => action.id)

it('names every triage action once, so none is without its place in the order', () => {
  expect(selectionActionIds(SELECTION_ACTIONS).sort()).toEqual(ids(triage).sort())
})

it("puts the actions in the user's order, a pair together", () => {
  const order = selectionActionIds(['handled', 'read', ...SELECTION_ACTIONS.filter((each) => each !== 'handled' && each !== 'read')])
  expect(ids(inOrder(triage, order)).slice(0, 5)).toEqual(['handled', 'unmarkHandled', 'markRead', 'markUnread', 'archive'])
})
