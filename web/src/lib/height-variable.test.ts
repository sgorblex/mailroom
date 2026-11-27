import { describe, expect, it } from 'vitest'

import { heightVariable } from './height-variable.ts'

const root = (): CSSStyleDeclaration => document.documentElement.style

describe('heightVariable', () => {
  it('leaves the variable to the element that took it over when the one before goes away', () => {
    const ref = heightVariable('--test-bar')
    const first = document.createElement('header')
    const second = document.createElement('header')
    const dropFirst = ref(first)
    const dropSecond = ref(second)
    // jsdom lays nothing out: each measures 0px.
    expect(root().getPropertyValue('--test-bar')).toBe('0px')
    if (typeof dropFirst !== 'function' || typeof dropSecond !== 'function') {
      throw new Error('the ref gives no cleanup')
    }
    dropFirst()
    expect(root().getPropertyValue('--test-bar')).toBe('0px')
    dropSecond()
    expect(root().getPropertyValue('--test-bar')).toBe('')
  })
})
