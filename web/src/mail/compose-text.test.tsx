import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { firstRef, state, composer, compose, sentNotice, field, body } from '@/test/compose.ts'
import { bodiesTo, fakeDraft, plainTextsAsked, savesOf, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('rich text', () => {
  /** The latest save, once the queue has settled on it. */
  const savedLast = async (form: HTMLElement, fetchMock: ReturnType<typeof stubMailApi>) => {
    await within(form).findByText('Saved')
    return savesOf(fetchMock).at(-1)
  }

  it('formats from the toolbar and its shortcuts, and saves HTML', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const toolbar = within(form).getByRole('toolbar', { name: 'Formatting' })

    await user.click(within(toolbar).getByRole('button', { name: 'Bold' }))
    expect(within(toolbar).getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
    await user.type(editor, 'Loud')
    await user.keyboard('{Control>}b{/Control}{Control>}i{/Control} soft')
    await user.click(within(toolbar).getByRole('button', { name: 'Bulleted list' }))

    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toBe('<ul style="margin: 0px;"><li><strong>Loud</strong><em> soft</em></li></ul>')
    expect(save?.fields.text).toBe('')
  })

  it('links only to web and mail addresses', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'See ')

    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Link' })
    const address = within(dialog).getByRole('textbox', { name: 'Web or mail address' })
    await user.type(address, 'javascript:alert(1){Enter}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/web address/)
    await user.clear(address)
    await user.type(address, 'example.org{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toMatch(/^<p style="margin: 0px;">See <a [^>]*href="https:\/\/example\.org"[^>]*>example\.org<\/a><\/p>$/)
  })

  it('switches to plain text with the server\'s conversion, after a warning, and back', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Hello')

    await user.click(within(form).getByRole('button', { name: 'More formatting' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Switch to plain text' }))
    const dialog = await screen.findByRole('dialog', { name: 'Plain text' })
    expect(dialog).toHaveTextContent(/formatting, links and images/)
    await user.click(within(dialog).getByRole('button', { name: 'Switch to plain text' }))

    await waitFor(() => {
      expect(field(form, 'Message')).toHaveValue('Hello')
    })
    expect(plainTextsAsked(fetchMock)).toEqual(['<p style="margin: 0px;">Hello</p>'])
    expect(within(form).queryByRole('toolbar')).not.toBeInTheDocument()
    const save = await savedLast(form, fetchMock)
    expect(save?.fields).toMatchObject({ html: null, text: 'Hello' })

    await user.type(field(form, 'Message'), '\n<b>')
    await user.click(within(form).getByRole('button', { name: 'Rich text' }))
    expect(await body(form)).toHaveTextContent('Hello<b>')
    expect((await savedLast(form, fetchMock))?.fields.html).toBe('<p style="margin: 0px;">Hello</p><p style="margin: 0px;">&lt;b&gt;</p>')
  })

  it('quotes a reply\'s original in HTML, below where the reply is typed', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Reply' }))
    const form = await composer('Reply')
    const editor = await body(form)
    await waitFor(() => {
      expect(editor).toHaveFocus()
    })
    expect(editor.querySelector('blockquote')).toHaveTextContent('Body of Message 2')

    await user.keyboard('Thanks')
    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toMatch(/^<p style="margin: 0px;">Thanks<\/p><p style="margin: 0px;">sender2@example.org wrote:<\/p><blockquote type="cite"><p/)
  })

  it('takes pasted images in place as inline parts, uploaded once', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    await user.type(editor, 'Look')

    const image = new File(['png'], 'shot.png', { type: 'image/png' })
    fireEvent.paste(editor, { clipboardData: { files: [image], types: ['Files'], getData: () => '' } })
    const shown = await within(editor).findByRole('img', { name: 'shot.png' })
    expect(shown.getAttribute('src')).toMatch(/^data:image\/png;base64,/)

    const first = await savedLast(form, fetchMock)
    const [contentId] = first?.fields.content_ids ?? []
    expect(contentId).toMatch(/@mailroom$/)
    expect(first?.files).toEqual(['shot.png'])
    expect(first?.fields.html).toContain(`<img src="cid:${contentId ?? ''}" alt="shot.png" style="max-width: 100%; height: auto;">`)
    expect(within(form).queryByRole('button', { name: 'Remove shot.png' })).not.toBeInTheDocument()

    await user.type(editor, '!')
    await waitFor(
      () => {
        expect(savesOf(fetchMock)).toHaveLength(2)
      }
    )
    const second = await savedLast(form, fetchMock)
    expect(second?.files).toEqual([])
    expect(second?.fields.content_ids).toEqual([])
    expect(second?.fields.keep).toEqual([{ ref: second?.fields.ref, part: '2', inline: true }])
  })

  it('pastes text copied with a picture of it as the text', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const editor = await body(await compose(user))
    const picture = new File(['png'], 'copied.png', { type: 'image/png' })
    const getData = (type: string) => (type === 'text/html' ? '<p>Copied cells</p>' : 'Copied cells')
    fireEvent.paste(editor, { clipboardData: { files: [picture], types: ['text/html', 'text/plain', 'Files'], getData } })
    await waitFor(() => {
      expect(editor).toHaveTextContent('Copied cells')
    })
    expect(within(editor).queryByRole('img')).not.toBeInTheDocument()
  })

  it('refuses a pasted image over the limits, and places nothing', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ attachmentMaxMb: 1 }))
    renderMailApp('/mail')
    const form = await compose(user)
    const editor = await body(form)
    const big = new File([new ArrayBuffer(2 ** 21)], 'big.png', { type: 'image/png' })
    fireEvent.paste(editor, { clipboardData: { files: [big], types: ['Files'], getData: () => '' } })
    expect(await within(form).findByRole('alert')).toHaveTextContent('1 MB')
    expect(within(editor).queryByRole('img')).not.toBeInTheDocument()
  })

  it('stays in rich text when the conversion to plain text fails', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ refuse: { 'POST /api/v1/mail/drafts?convert=text': { status: 502, body: {} } } }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Hello')

    await user.click(within(form).getByRole('button', { name: 'More formatting' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Switch to plain text' }))
    const dialog = await screen.findByRole('dialog', { name: 'Plain text' })
    await user.click(within(dialog).getByRole('button', { name: 'Switch to plain text' }))
    await waitFor(() => {
      expect(within(form).getAllByRole('alert').map((each) => each.textContent)).toContain('Could not switch to plain text.')
    })
    expect(within(form).getByRole('toolbar', { name: 'Formatting' })).toBeInTheDocument()
    expect(await body(form)).toHaveTextContent('Hello')
  })

  it('drops a deleted image\'s part once a save replaced its version, so an undo cannot break saves', async () => {
    const user = userEvent.setup()
    const pic = { part: '2', name: 'pic.png', type: 'image/png', size: 3, content_id: 'pic@m' }
    const draft = fakeDraft(WORK, 41, { html: '<p>Hi<img src="cid:pic@m" alt="pic.png"></p>', text: 'Hi', inline: [pic] })
    const fetchMock = stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    const editor = await body(form)
    await within(editor).findByRole('img', { name: 'pic.png' })

    await user.click(editor)
    await user.keyboard('{Control>}a{/Control}{Backspace}Bye')
    await within(form).findByText('Saved')
    await user.keyboard('{Control>}z{/Control}{Control>}z{/Control}{Control>}z{/Control}!')
    await waitFor(
      () => {
        expect(savesOf(fetchMock).length).toBeGreaterThanOrEqual(2)
      }
    )
    await within(form).findByText('Saved')
    for (const save of savesOf(fetchMock)) {
      expect(save.fields.keep).not.toContainEqual(expect.objectContaining({ ref: draft.ref, inline: true }))
    }
  })

  it('carries a forward\'s inline images, shown from the original', async () => {
    const user = userEvent.setup()
    const fake = state()
    fake.inline = { [firstRef]: [{ part: '4', name: 'logo.png', type: 'image/png', size: 3, content_id: 'logo@x' }] }
    const fetchMock = stubMailApi(fake)
    renderMailApp(`/mail?message=${firstRef}`)
    await user.click(await screen.findByRole('button', { name: 'Forward' }))
    const form = await composer('Forward')
    const logo = (await body(form)).querySelector('img[src]')
    expect(logo?.getAttribute('src')).toBe(`/api/v1/mail/messages/${encodeURIComponent(firstRef)}/parts/4`)

    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Send' }))
    await sentNotice()
    expect(savesOf(fetchMock)[0]?.fields.keep).toEqual([{ ref: firstRef, part: '4', inline: true }])
  })

  it('restore a saved HTML draft as it was written', async () => {
    const draft = fakeDraft(WORK, 41, { html: '<p>Hi <strong>there</strong></p>', text: 'Hi there' })
    stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const editor = await body(await composer('Draft'))
    expect(editor.querySelector('strong')).toHaveTextContent('there')
  })

  it('keeps the tables of a draft that is opened, edited and saved', async () => {
    const user = userEvent.setup()
    const table =
      '<table border="1" cellpadding="4"><tbody><tr><th>Domain</th><th>Extension</th><th align="right">Cost</th></tr>' +
      '<tr><td style="border: 1px solid;" rowspan="2">example.org</td><td>.net</td><td align="right">10</td></tr>' +
      '<tr><td>.eu</td><td align="right">12</td></tr></tbody></table>'
    const draft = fakeDraft(WORK, 41, { html: `${table}${table}<p>Bye</p>`, text: 'Bye' })
    const fetchMock = stubMailApi(state({ drafts: [draft] }))
    renderMailApp(`/mail?compose=${draft.ref}`)
    const form = await composer('Draft')
    const editor = await body(form)
    expect(within(editor).getAllByRole('table')).toHaveLength(2)
    await expectNoAxeViolations(form)

    await user.click(within(editor).getByText('Bye'))
    await user.keyboard('now ')
    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toMatch(/now/)
    expect(save?.fields.html).toContain(`${table}${table}<p>`)
  })

  it('keeps the cells of a pasted table', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    const html = '<table><tr><td colspan="2" style="border:1px solid;position:fixed">Both</td></tr><tr><td>A</td><td>B</td></tr></table>'
    const getData = (type: string) => (type === 'text/html' ? html : '')
    fireEvent.paste(await body(form), { clipboardData: { files: [], types: ['text/html'], getData } })
    const save = await savedLast(form, fetchMock)
    expect(save?.fields.html).toContain(
      '<table><tbody><tr><td style="border: 1px solid;" colspan="2">Both</td></tr><tr><td>A</td><td>B</td></tr></tbody></table>',
    )
  })
})

describe('address suggestions', () => {
  const addressBook = [
    { name: 'Ada Lovelace', address: 'ada@example.org', sent: true },
    { name: '', address: 'adam@example.org', sent: false },
    { name: 'Hal', address: 'hal@example.org', sent: false },
  ]
  const asked = (fetchMock: ReturnType<typeof stubMailApi>) => bodiesTo(fetchMock, '/api/v1/mail/addresses')
  const chips = (form: HTMLElement) => within(within(form).getByRole('list', { name: 'To recipients' })).getAllByRole('listitem')

  it('suggests from the index as the user types, and picks one as a chip from the keyboard', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)

    await user.type(field(form, 'To'), 'ad')
    const list = await within(form).findByRole('listbox', { name: 'Suggested To addresses' })
    const options = await within(list).findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['Ada Lovelaceada@example.org', 'adam@example.org'])
    // Asked once typing paused, with what was typed in the body, never in the URL.
    expect(asked(fetchMock).at(-1)).toEqual({ q: 'ad' })
    expect(fetchMock.mock.calls.every(([path]) => !String(path).includes('?q='))).toBe(true)

    await user.keyboard('{ArrowDown}{Enter}')
    expect(chips(form).map((chip) => chip.textContent)).toEqual(['Ada Lovelace <ada@example.org>'])
    expect(field(form, 'To')).toHaveValue('')

    // One already a chip is not offered again; Tab picks the highlighted one.
    await user.type(field(form, 'To'), 'ad')
    await within(form).findByRole('option', { name: 'adam@example.org' })
    expect(within(form).queryByRole('option', { name: /ada@example.org/ })).not.toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Tab}')
    expect(chips(form)).toHaveLength(2)
    expect(field(form, 'To')).toHaveFocus()

    await user.type(await body(form), 'Hello')
    await within(form).findByText('Saved')
    expect(savesOf(fetchMock).at(-1)?.fields.to).toEqual([
      { name: 'Ada Lovelace', address: 'ada@example.org' },
      { name: '', address: 'adam@example.org' },
    ])
  })

  it('keeps the list while the next answer is on its way, narrowed to what still matches', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ad')
    await within(form).findByRole('option', { name: 'adam@example.org' })
    await user.type(field(form, 'To'), 'am')
    expect(within(form).getAllByRole('option').map((option) => option.textContent)).toEqual(['adam@example.org'])
  })

  it('picks by a click, closes on Escape, and commits what was typed on Enter with none highlighted', async () => {
    const user = userEvent.setup()
    stubMailApi(state({ addressBook }))
    renderMailApp('/mail')
    const form = await compose(user)

    await user.click(within(form).getByRole('button', { name: 'Cc and Bcc' }))
    expect(within(form).getByRole('combobox', { name: 'Cc' })).toHaveFocus()
    await user.type(field(form, 'Cc'), 'lovel')
    await user.click(await within(form).findByRole('option', { name: /ada@example.org/ }))
    expect(within(form).getByRole('list', { name: 'Cc recipients' })).toHaveTextContent('Ada Lovelace <ada@example.org>')
    expect(field(form, 'Cc')).toHaveFocus()

    await user.type(field(form, 'To'), 'hal')
    await within(form).findByRole('option', { name: /hal@example.org/ })
    await user.keyboard('{Escape}')
    expect(within(form).queryByRole('option')).not.toBeInTheDocument()
    expect(await composer()).toBeInTheDocument()
    expect(field(form, 'To')).toHaveValue('hal')

    await user.type(field(form, 'To'), '@else.org{Enter}')
    expect(chips(form).map((chip) => chip.textContent)).toEqual(['hal@else.org'])
  })
})

describe('added recipients', () => {
  const chip = (form: HTMLElement, name: string) => within(form).getByRole('button', { name })
  const listed = (form: HTMLElement, label: string) =>
    within(within(form).getByRole('list', { name: `${label} recipients` }))
      .getAllByRole('listitem')
      .map((item) => item.textContent)
  const transfer = () => {
    const types: string[] = []
    return { types, setData: (type: string) => types.push(type), effectAllowed: 'none', dropEffect: 'none' }
  }

  it('moves one to another field from its menu by keyboard, keeping the focus on it', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ada@example.org, Bob <bob@example.org>{Enter}')

    chip(form, 'Bob <bob@example.org>').focus()
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Actions for bob@example.org' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit', 'Move to Cc', 'Move to Bcc'])
    await user.keyboard('{ArrowDown}{Enter}')

    expect(listed(form, 'To')).toEqual(['ada@example.org'])
    expect(listed(form, 'Cc')).toEqual(['Bob <bob@example.org>'])
    expect(chip(form, 'Bob <bob@example.org>')).toHaveFocus()
    await waitFor(() => {
      expect(savesOf(fetchMock).at(-1)?.fields.cc).toEqual([{ name: 'Bob', address: 'bob@example.org' }])
    })
    await expectNoAxeViolations()
  })

  it('keeps one address of a move onto a field that holds it', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'Ada@example.org{Enter}')
    await user.click(within(form).getByRole('button', { name: 'Cc and Bcc' }))
    await user.type(field(form, 'Cc'), 'ada@example.org{Enter}')
    await user.click(chip(form, 'Ada@example.org'))
    await user.click(await screen.findByRole('menuitem', { name: 'Move to Cc' }))
    expect(within(form).queryByRole('list', { name: 'To recipients' })).not.toBeInTheDocument()
    expect(listed(form, 'Cc')).toEqual(['ada@example.org'])
  })

  it('edits one as text in its field, name included', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), '"Lovelace, Ada" <ada@example.og>{Enter}')
    await user.click(chip(form, 'Lovelace, Ada <ada@example.og>'))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(field(form, 'To')).toHaveFocus()
    expect(field(form, 'To')).toHaveValue('"Lovelace, Ada" <ada@example.og>')
    await user.keyboard('{ArrowLeft}{Backspace}rg{Enter}')
    expect(listed(form, 'To')).toEqual(['Lovelace, Ada <ada@example.org>'])
  })

  it('drags one to Bcc, shown for the drag and hidden again when it is dropped nowhere', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(field(form, 'To'), 'ada@example.org{Enter}')
    const item = () => within(within(form).getByRole('list', { name: 'To recipients' })).getByRole('listitem')

    const dataTransfer = transfer()
    fireEvent.dragStart(item(), { dataTransfer })
    await within(form).findByRole('combobox', { name: 'Bcc' })
    // Its own field does not take it.
    expect(fireEvent.dragOver(field(form, 'To'), { dataTransfer })).toBe(true)
    fireEvent.dragEnd(item(), { dataTransfer })
    expect(within(form).queryByRole('combobox', { name: 'Bcc' })).not.toBeInTheDocument()

    fireEvent.dragStart(item(), { dataTransfer })
    const bcc = await within(form).findByRole('combobox', { name: 'Bcc' })
    expect(fireEvent.dragOver(bcc, { dataTransfer })).toBe(false)
    fireEvent.drop(bcc, { dataTransfer })
    expect(listed(form, 'Bcc')).toEqual(['ada@example.org'])
    expect(within(form).queryByRole('list', { name: 'To recipients' })).not.toBeInTheDocument()
  })
})

describe('saved texts', () => {
  const thanks = { id: 1, name: 'Thanks', html: '<p style="margin: 0px;">Many <strong>thanks</strong></p>', text: 'Many thanks' }

  it('go at the cursor, in rich and in plain text', async () => {
    const user = userEvent.setup()
    const fetchMock = stubMailApi({ ...state(), savedTexts: [thanks] })
    renderMailApp('/mail')
    const form = await compose(user)
    await user.type(await body(form), 'Hi. ')
    await user.click(await within(form).findByRole('button', { name: 'Saved texts' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Thanks' }))
    expect(await body(form)).toHaveFocus()
    await within(form).findByText('Saved')
    expect(savesOf(fetchMock).at(-1)?.fields.html).toBe('<p style="margin: 0px;">Hi. Many <strong>thanks</strong></p>')

    await user.click(within(form).getByRole('button', { name: 'More formatting' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Switch to plain text' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Plain text' })).getByRole('button', { name: 'Switch to plain text' }))
    await waitFor(() => {
      expect(field(form, 'Message')).toHaveValue('Hi. Many thanks')
    })
    const text = field(form, 'Message') as HTMLTextAreaElement
    text.setSelectionRange(0, 3)
    await user.click(within(form).getByRole('button', { name: 'Saved texts' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Thanks' }))
    expect(text).toHaveValue('Many thanks Many thanks')
    expect(text).toHaveFocus()
    expect(text.selectionStart).toBe('Many thanks'.length)

    fireEvent.change(text, { target: { value: 'x'.repeat(99_995) } })
    await user.click(within(form).getByRole('button', { name: 'Saved texts' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Thanks' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('The message would be too long with this text.')
    expect(text.value).toHaveLength(99_995)
  })

  it('are not offered without any', async () => {
    const user = userEvent.setup()
    stubMailApi(state())
    renderMailApp('/mail')
    const form = await compose(user)
    await body(form)
    expect(within(form).queryByRole('button', { name: 'Saved texts' })).not.toBeInTheDocument()
  })
})
