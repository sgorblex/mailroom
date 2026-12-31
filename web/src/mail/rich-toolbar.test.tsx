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

describe('the look of the text', () => {
  const HTML = line('Read this')

  it('is struck out, sized and coloured from the toolbar, and back', async () => {
    const { editor, saved, toolbar, pick, user } = await renderEditor(HTML)
    editor.commands.setTextSelection({ from: 1, to: 5 })
    await pick('More formatting', 'Strikethrough')
    expect(saved()).toBe(line('<s>Read</s> this'))
    await pick('More formatting', 'Strikethrough')

    await pick('Text style', 'Large text')
    expect(saved()).toBe(line('<span style="font-size: 1.3em;">Read</span> this'))
    await pick('Text style', 'Normal text')
    expect(saved()).toBe(HTML)

    await pick('Colour', 'Red text')
    expect(saved()).toBe(line('<span style="color: rgb(185, 28, 28);">Read</span> this'))
    await pick('Colour', 'Blue text')
    await pick('Colour', 'Yellow highlight')
    expect(saved()).toBe(
      line('<span style="background-color: rgb(254, 240, 138); color: rgb(26, 27, 28);"><span style="color: rgb(29, 78, 216);">Read</span></span> this'),
    )
    await user.click(toolbar.getByRole('button', { name: 'Colour' }))
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Blue text' })).toBeChecked()
    expect(screen.getByRole('menuitemcheckbox', { name: 'Red text' })).not.toBeChecked()
    await user.click(screen.getByRole('menuitem', { name: 'No colour' }))
    expect(saved()).toBe(HTML)
  })

  it('of a highlight is read back as it was put, its ink no colour of the text', async () => {
    const html = line('<span style="background-color: rgb(254, 240, 138); color: rgb(26, 27, 28);">Read</span> this')
    const { editor, saved, pick } = await renderEditor(html)
    editor.commands.insertContentAt(10, '!')
    expect(saved()).toBe(html.replace('this', 'this!'))
    editor.commands.setTextSelection({ from: 1, to: 5 })
    await pick('Colour', 'Yellow highlight')
    expect(saved()).toBe(line('Read this!'))
  })

  it('is no longer that of the block it is in once taken off', async () => {
    const { editor, saved, pick } = await renderEditor('<ul style="margin: 0px; color: red; font-size: 20px;"><li>One</li></ul>')
    editor.commands.selectAll()
    await pick('Colour', 'No colour')
    await pick('Text style', 'Normal text')
    expect(saved()).toBe('<ul style="margin: 0px;"><li>One</li></ul>')
  })

  it('has a colour all of it only when all of it does', async () => {
    const { editor, saved, pick } = await renderEditor(HTML)
    editor.commands.setTextSelection({ from: 1, to: 5 })
    await pick('Colour', 'Red text')
    editor.commands.selectAll()
    await pick('Colour', 'Red text')
    expect(saved()).toBe(line('<span style="color: rgb(185, 28, 28);">Read this</span>'))
  })

  it('may be of the colour a highlight is written with', async () => {
    const { editor, saved } = await renderEditor(line('<span style="color: rgb(26, 27, 28);">Read</span> this'))
    editor.commands.insertContentAt(10, '!')
    expect(saved()).toContain('color: rgb(26, 27, 28)')
  })

  it('starts on the right where it is written so', async () => {
    const { editor, saved, pick } = await renderEditor('<p dir="rtl" style="margin: 0px;">One</p>')
    editor.commands.focus('start')
    await pick('Alignment', 'Align left')
    expect(saved()).toBe('<p style="margin: 0px; text-align: left;" dir="rtl">One</p>')
    await pick('Alignment', 'Align right')
    expect(saved()).toBe('<p style="margin: 0px;" dir="rtl">One</p>')
  })

  it('is aligned by the line, to the left as it is by default', async () => {
    const { editor, saved, pick } = await renderEditor(`${HTML}<table><tbody><tr><th>One</th></tr></tbody></table>`)
    editor.commands.setTextSelection(2)
    await pick('Alignment', 'Centre')
    expect(saved()).toMatch(/^<p style="margin: 0px; text-align: center;">Read this<\/p>/)
    await pick('Alignment', 'Align left')
    expect(saved()).toContain(HTML)
    // A header's text is in the middle unless it says otherwise.
    editor.commands.setTextSelection(16)
    await pick('Alignment', 'Align left')
    expect(saved()).toContain('<th><p style="margin: 0px; text-align: left;">One</p></th>')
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

describe('undo and redo', () => {
  it('take the last change back and make it again, from their buttons', async () => {
    const { editor, saved, toolbar, user } = await renderEditor('')
    expect(toolbar.getByRole('button', { name: 'Undo change' })).toBeDisabled()
    act(() => {
      editor.commands.insertContent('One')
    })
    expect(toolbar.getByRole('button', { name: 'Redo change' })).toBeDisabled()
    await user.click(toolbar.getByRole('button', { name: 'Undo change' }))
    expect(saved()).toBe(line('<br>'))
    await user.click(toolbar.getByRole('button', { name: 'Redo change' }))
    expect(saved()).toBe(line('One'))
  })
})

describe('the last menu', () => {
  it('moves an item of a list in and out, where it can go', async () => {
    const { editor, saved, toolbar, pick, user } = await renderEditor('<ul><li>One</li><li>Two</li></ul>')
    editor.commands.setTextSelection(3)
    await user.click(toolbar.getByRole('button', { name: 'More formatting' }))
    expect(await screen.findByRole('menuitem', { name: 'Move item out' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Move item in' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    editor.commands.setTextSelection(10)
    await pick('More formatting', 'Move item in')
    expect(saved()).toBe('<ul><li>One<ul style="margin: 0px;"><li>Two</li></ul></li></ul>')
    await pick('More formatting', 'Move item out')
    expect(saved()).toBe('<ul><li>One</li><li>Two</li></ul>')
  })

  it('puts a line across the message, and the cursor below it, never on the signature', async () => {
    const signature = '<div data-mailroom-signature=""><p>Me</p></div>'
    const { editor, saved, pick } = await renderEditor(`${line('One')}${signature}`)
    editor.commands.setTextSelection(2)
    await pick('More formatting', 'Horizontal line')
    act(() => {
      editor.commands.insertContent('Two')
    })
    expect(saved()).toBe(`${line('One')}<hr>${line('Two')}${signature}`)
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
