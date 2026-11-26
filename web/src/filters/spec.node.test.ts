import { describe, expect, it } from 'vitest'

import schema from '@/test/filter-schema.json'

import {
  AGE_CRITERIA,
  changeKind,
  freshLeaf,
  missingArgs,
  newSpecModel,
  readSpec,
  readsAge,
  SpecShapeError,
  writeSpec,
  type CriterionNode,
} from './spec.ts'
import { readVocabulary } from './vocabulary.ts'

const vocabulary = readVocabulary(schema)

const NERDS = {
  criterion: {
    and: [{ type: 'from_is', args: { addr: 'list@nerds.edu' } }, { not: { type: 'is_read' } }],
  },
  action: { seq: [{ type: 'mark_as_read' }, { type: 'move_to', args: { folder: ['Lists', 'Nerds'] } }] },
}

describe('readSpec and writeSpec', () => {
  it('round-trips a spec', () => {
    expect(writeSpec(readSpec(NERDS))).toEqual(NERDS)
  })

  it('writes one action as a leaf and flattens nested sequences', () => {
    const one = { criterion: { type: 'anything' }, action: { type: 'trash' } }
    expect(writeSpec(readSpec(one))).toEqual(one)
    const nested = {
      criterion: { type: 'anything' },
      action: { seq: [{ seq: [{ type: 'star' }, { type: 'mark_as_read' }] }, { type: 'no_op' }] },
    }
    expect(writeSpec(readSpec(nested))['action']).toEqual({
      seq: [{ type: 'star' }, { type: 'mark_as_read' }, { type: 'no_op' }],
    })
  })

  it('names where a spec is not one', () => {
    expect(() => readSpec({ criterion: { and: [] }, action: { type: 'star' } })).toThrow(
      expect.objectContaining({ where: 'criterion', problem: 'emptyList', group: 'and' }),
    )
    expect(() => readSpec({ criterion: { or: [{ nope: 1 }] }, action: { type: 'star' } })).toThrow(
      expect.objectContaining({ where: 'criterion.or[0]', problem: 'noType' }),
    )
    expect(() => readSpec([])).toThrow(SpecShapeError)
  })
})

describe('changeKind', () => {
  const leaf = readSpec({ criterion: { type: 'from_contains', args: { addr: 'a@b' } }, action: { type: 'star' } })
    .criterion

  it('keeps the arguments two leaf types share', () => {
    expect(writeSpec({ criterion: changeKind(vocabulary, leaf, 'leaf:from_is'), actions: [] })['criterion']).toEqual({
      type: 'from_is',
      args: { addr: 'a@b' },
    })
  })

  it('wraps a leaf into a group or a not, and swaps and for or', () => {
    const { key, ...content } = leaf
    const group = changeKind(vocabulary, leaf, 'and')
    expect(group).toMatchObject({ key, kind: 'and', children: [content] })
    expect(changeKind(vocabulary, group, 'or')).toMatchObject({ key, kind: 'or', children: [content] })
    const negated: CriterionNode = changeKind(vocabulary, leaf, 'not')
    expect(negated).toMatchObject({ key, kind: 'not', child: content })
    expect(changeKind(vocabulary, negated, 'or')).toMatchObject({ kind: 'or', children: [content] })
  })
})

describe('freshLeaf', () => {
  it('keeps a folder only when the account it is in stays the same', () => {
    const toAccount = freshLeaf(vocabulary.actions, 'move_to_account', { folder: ['Archive'] }, 'move_to')
    expect(toAccount.args).toEqual({ account: undefined, folder: [] })
    const back = freshLeaf(vocabulary.actions, 'move_to', { account: 2, folder: ['Family'] }, 'move_to_account')
    expect(back.args).toEqual({ folder: [] })
    expect(freshLeaf(vocabulary.actions, 'trash', { folder: ['Archive'] }, 'move_to').args).toEqual({
      folder: ['Archive'],
    })
  })
})

describe('missingArgs', () => {
  it('flags a new filter until its address and folder are set', () => {
    const model = newSpecModel(vocabulary)
    expect(missingArgs(model, vocabulary)).toBe(true)
    const [action] = model.actions
    const filled = {
      criterion: { ...model.criterion, args: { addr: 'news@example.org' } } as CriterionNode,
      actions: action === undefined ? [] : [{ ...action, args: { folder: ['News'] } }],
    }
    expect(missingArgs(filled, vocabulary)).toBe(false)
  })

  it('flags a move to another account until its account is chosen', () => {
    const model = (args: Record<string, unknown>) =>
      readSpec({ criterion: { type: 'anything' }, action: { type: 'move_to_account', args } })
    expect(missingArgs(model({ folder: ['Family'] }), vocabulary)).toBe(true)
    expect(missingArgs(model({ account: 2, folder: ['Family'] }), vocabulary)).toBe(false)
  })
})

describe('readsAge', () => {
  const trash = { type: 'trash' }

  it('names criteria the filter engine has', () => {
    const types = vocabulary.criteria.map((def) => def.type)
    expect(AGE_CRITERIA.every((type) => types.includes(type))).toBe(true)
  })

  it('finds an age criterion anywhere in the criterion, under not too', () => {
    const days = { type: 'older_than_days', args: { days: 30 } }
    expect(readsAge({ criterion: days, action: trash })).toBe(true)
    expect(readsAge({ criterion: { not: { type: 'older_than', args: { cutoff_date: '2026-01-01' } } }, action: trash })).toBe(true)
    expect(readsAge({ criterion: { or: [{ type: 'is_read' }, { and: [{ type: 'anything' }, days] }] }, action: trash })).toBe(true)
    expect(readsAge(NERDS)).toBe(false)
    expect(readsAge({ criterion: { type: 'anything' }, action: trash })).toBe(false)
  })

  it('counts a spec it cannot read as reading an age', () => {
    expect(readsAge(null)).toBe(true)
    expect(readsAge({ action: trash })).toBe(true)
    expect(readsAge({ criterion: { and: 'x' }, action: trash })).toBe(true)
  })
})
