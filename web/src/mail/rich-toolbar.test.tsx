import { act, screen, waitFor, within } from '@testing-library/react'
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

describe('images', () => {
  it('keep the rest of their look when resized, and their place when another is added', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 10, close: () => undefined }))
    const { editor, saved, toolbar, pick, user } = await renderEditor('<p>A<img src="cid:a@x" style="border: 1px solid; width: 900px;"></p>', { onImages: () => ['b@x'] })
    editor.commands.setNodeSelection(2)
    await toolbar.findByRole('button', { name: 'Image' })
    await pick('Image', 'Small')
    expect(saved()).toContain('style="max-width: 100%; height: auto; border: 1px solid;"')
    await user.upload(screen.getByLabelText('Add an image', { selector: 'input' }), new File(['x'], 'b.png', { type: 'image/png' }))
    await vi.waitFor(() => {
      expect(saved()?.match(/cid:\w@x/g)).toEqual(['cid:a@x', 'cid:b@x'])
    })
  })

  const photo = new File(['x'], 'cat.png', { type: 'image/png' })

  /** The one image of what was saved. */
  const image = (html: string | null) => new DOMParser().parseFromString(html ?? '', 'text/html').querySelector('img')

  it('are added by a button, no wider than leaves room for the text, then sized and described', async () => {
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 4000, close: () => undefined }))
    const { editor, saved, toolbar, pick, user } = await renderEditor('', { onImages: () => ['one@mailroom'] })
    await user.click(toolbar.getByRole('button', { name: 'Add an image' }))
    await user.upload(screen.getByLabelText('Add an image', { selector: 'input' }), photo)
    await waitFor(() => {
      expect(saved()).toBe('<p style="margin: 0px;"><img src="cid:one@mailroom" alt="cat.png" width="480" style="max-width: 100%; height: auto;"></p>')
    })

    act(() => {
      editor.commands.setNodeSelection(1)
    })
    await pick('Image', 'Small')
    expect(image(saved())?.getAttribute('width')).toBe('240')
    await pick('Image', 'Original size')
    expect(image(saved())?.hasAttribute('width')).toBe(false)
    await pick('Image', 'Description')
    const dialog = within(await screen.findByRole('dialog', { name: 'Description' }))
    const words = dialog.getByRole('textbox', { name: /What the image shows/ })
    await user.clear(words)
    await user.type(words, 'My cat{Enter}')
    expect(image(saved())?.alt).toBe('My cat')
    await pick('Image', 'Remove image')
    expect(saved()).toBe(line('<br>'))
  })

  it('keep the size and the look they came with', async () => {
    const html = '<p><img src="cid:a@b" alt="" width="90" height="30" style="border: 1px solid;">Hi</p>'
    const { editor, saved } = await renderEditor(html)
    editor.commands.insertContentAt(4, '!')
    expect(saved()).toBe(html.replace('Hi', 'Hi!'))
  })

  it('have no button where none can go', async () => {
    const { toolbar } = await renderEditor('', { onImages: undefined })
    expect(toolbar.queryByRole('button', { name: 'Add an image' })).not.toBeInTheDocument()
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
