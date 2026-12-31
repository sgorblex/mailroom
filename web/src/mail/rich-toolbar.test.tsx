import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { renderEditor } from '@/test/rich-editor.tsx'

afterEach(() => {
  vi.unstubAllGlobals()
})

const line = (text: string): string => `<p style="margin: 0px;">${text}</p>`

describe('headings', () => {
  it('are made of the text at the cursor, and made text again', async () => {
    const { editor, saved, toolbar, pick, user } = await renderEditor(`${line('Plan')}${line('First')}`)
    editor.commands.setTextSelection(1)

    await pick('Text style', 'Large heading')
    expect(saved()).toBe(`<h1 style="margin: 0px;">Plan</h1>${line('First')}`)

    await user.click(toolbar.getByRole('button', { name: 'Text style' }))
    const menu = within(screen.getByRole('menu', { name: 'Text style' }))
    expect(menu.getByRole('menuitemcheckbox', { name: 'Large heading' })).toBeChecked()
    expect(menu.getByRole('menuitemcheckbox', { name: 'Normal text' })).not.toBeChecked()
    await expectNoAxeViolations(document.body)
    await user.click(menu.getByRole('menuitemcheckbox', { name: 'Normal text' }))
    expect(saved()).toBe(`${line('Plan')}${line('First')}`)
  })

  it('keep the space of each of the lines selected', async () => {
    const tight = '<p style="margin: 0px;">One</p>'
    const spaced = '<p>Two</p>'
    const { editor, saved, pick } = await renderEditor(`${tight}${spaced}`)
    editor.commands.selectAll()

    await pick('Text style', 'Heading')
    expect(saved()).toBe('<h2 style="margin: 0px;">One</h2><h2>Two</h2>')
    await pick('Text style', 'Normal text')
    expect(saved()).toBe(`${tight}${spaced}`)
  })

  it('leave a # the user writes alone', async () => {
    const { editor, saved, user } = await renderEditor('')
    await user.type(editor.view.dom, '# 1')
    expect(saved()).toBe(line('# 1'))
  })
})

describe('tables', () => {
  it('are put in, changed and taken out from the toolbar', async () => {
    const { editor, saved, toolbar, pick, user } = await renderEditor('')
    await user.click(toolbar.getByRole('button', { name: 'Insert a table' }))
    expect(toolbar.queryByRole('button', { name: 'Insert a table' })).not.toBeInTheDocument()
    await user.keyboard('Name')
    await pick('Table', 'Header row')
    expect(saved()).toMatch(/<th[^>]*>Name<\/th>/)
    await pick('Table', 'Delete table')
    expect(saved()).toBe(line('<br>'))
    expect(editor.isActive('table')).toBe(false)
  })

  it('with rows of different lengths say why they take no more', async () => {
    const { editor, toolbar, user } = await renderEditor('<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></tbody></table>')
    editor.commands.setTextSelection(4)
    await user.click(toolbar.getByRole('button', { name: 'Table' }))
    const item = await screen.findByRole('menuitem', { name: /Add a row below/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveTextContent('The rows of this table have different lengths.')
    await expectNoAxeViolations(document.body)
  })
})

it('keeps the buttons used less in a menu on a phone', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  const onPlainText = vi.fn()
  const { editor, saved, toolbar, pick } = await renderEditor(line('One'), { onPlainText })
  editor.commands.setTextSelection(1)
  expect(toolbar.queryByRole('button', { name: 'Numbered list' })).not.toBeInTheDocument()

  await pick('More formatting', 'Numbered list')
  await vi.waitFor(() => {
    expect(saved()).toBe('<ol style="margin: 0px;"><li>One</li></ol>')
  })
  await pick('More formatting', 'Switch to plain text')
  await vi.waitFor(() => {
    expect(onPlainText).toHaveBeenCalledOnce()
  })
})
