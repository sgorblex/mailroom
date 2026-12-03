import { describe, expect, it } from 'vitest'

import { UnsavedChanges } from './unsaved.ts'

describe('UnsavedChanges', () => {
  it('counts a form changed until it is submitted without failing, reset or gone, and what a section holds', () => {
    const changes = new UnsavedChanges()
    const page = document.createElement('div')
    page.innerHTML = '<form><input name="a"></form><input name="outside">'
    document.body.append(page)
    const stop = changes.watch(page)
    const form = page.querySelector('form')
    const field = page.querySelector('input')
    if (form === null || field === null) throw new Error('no form')

    page.querySelector<HTMLInputElement>('[name=outside]')?.dispatchEvent(new Event('input', { bubbles: true }))
    expect(changes.any()).toBe(false)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    expect(changes.any()).toBe(true)
    form.dispatchEvent(new Event('submit', { bubbles: true }))
    expect(changes.any()).toBe(false)
    // Its save failed: unsaved again, until it is changed and saved.
    form.insertAdjacentHTML('beforeend', '<p role="alert">Could not save.</p>')
    expect(changes.any()).toBe(true)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    form.querySelector('[role=alert]')?.remove()
    form.dispatchEvent(new Event('submit', { bubbles: true }))
    expect(changes.any()).toBe(false)
    field.setAttribute('aria-invalid', 'true')
    expect(changes.any()).toBe(true)
    field.removeAttribute('aria-invalid')
    field.dispatchEvent(new Event('change', { bubbles: true }))
    form.remove()
    expect(changes.any()).toBe(false)

    const key = {}
    changes.hold(key, true)
    expect(changes.any()).toBe(true)
    changes.hold(key, false)
    expect(changes.any()).toBe(false)
    changes.hold(key, true)
    changes.drop()
    expect(changes.any()).toBe(false)
    stop()
    page.remove()
  })
})
