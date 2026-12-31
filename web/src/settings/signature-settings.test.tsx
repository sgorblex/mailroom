import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bodiesTo, HOME, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { openRow } from '@/test/setting-rows.ts'
import { renderSettings, loadSettingsCode } from '@/test/settings-app.tsx'

await loadSettingsCode()

afterEach(() => {
  vi.unstubAllGlobals()
})

const IDENTITIES = {
  [WORK]: [
    { address: 'me@work.example', name: 'Me', default: true },
    { address: 'alias@work.example', name: null },
  ],
  [HOME]: [{ address: 'me@home.example', name: 'Me' }],
}

function stub(html = '<p>Me, <strong>at work</strong></p>'): ReturnType<typeof stubMailApi> {
  const full = { id: 1, name: 'Full', html, text: 'Me, at work', default: true }
  return stubMailApi({
    accounts: [WORK, HOME],
    folders: {},
    messages: {},
    views: {},
    identities: IDENTITIES,
    signatures: { [WORK]: { 'me@work.example': [full] } },
  })
}

/** The signatures of one of the work account's addresses. */
async function open(address: string): Promise<HTMLElement> {
  renderSettings(`/settings/accounts/${String(WORK)}`)
  await openRow('Signatures')
  return await screen.findByRole('region', { name: address })
}

async function text(section: HTMLElement): Promise<HTMLElement> {
  return await within(section).findByRole('textbox', { name: 'Text' })
}

const PATH = `/api/v1/accounts/${String(WORK)}/signatures`

describe("An account's signatures", () => {
  it("are listed by address; an address's first is its default", async () => {
    const user = userEvent.setup()
    const fetchMock = stub()
    const alias = await open('alias@work.example')
    expect(screen.queryByRole('region', { name: 'me@home.example' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'me@work.example' })).getByRole('listitem')).toHaveTextContent('Full · Default')

    await user.click(within(alias).getByRole('button', { name: 'Add a signature to alias@work.example' }))
    expect(within(alias).getByRole('textbox', { name: 'Name' })).toHaveValue('Signature')
    expect(within(alias).getByRole('checkbox')).toBeChecked()
    await user.click(await text(alias))
    await user.keyboard('The alias')
    await user.click(within(alias).getByRole('button', { name: 'Save signature' }))

    await waitFor(() => {
      expect(within(alias).getByRole('status')).toHaveTextContent('Signature saved.')
    })
    expect(bodiesTo(fetchMock, PATH).filter((body) => body !== null)).toEqual([
      { address: 'alias@work.example', name: 'Signature', html: '<p style="margin: 0px;">The alias</p>', default: true },
    ])
    expect(within(alias).getByRole('listitem')).toHaveTextContent('Signature · DefaultThe alias')
  })

  it('are added, made the default and removed, one name each', async () => {
    const user = userEvent.setup()
    stub()
    const mine = await open('me@work.example')
    await user.click(within(mine).getByRole('button', { name: 'Add a signature to me@work.example' }))
    expect(within(mine).getByRole('checkbox')).not.toBeChecked()
    await user.click(await text(mine))
    await user.keyboard('M.')
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    expect(within(mine).getByRole('alert')).toHaveTextContent('Give the signature a name.')
    const name = within(mine).getByRole('textbox', { name: 'Name' })
    await user.type(name, 'full')
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    expect(await within(mine).findByRole('alert')).toHaveTextContent('already has a signature with this name')
    await user.clear(name)
    await user.type(name, 'Short')
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))

    await user.click(await within(mine).findByRole('button', { name: 'Edit the signature Short' }))
    expect(await text(mine)).toHaveTextContent('M.')
    await user.click(within(mine).getByRole('checkbox'))
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    await waitFor(() => {
      expect(within(mine).getAllByRole('listitem').map((item) => item.textContent.includes('Default'))).toEqual([false, true])
    })

    await user.click(within(mine).getByRole('button', { name: 'Remove the signature Full' }))
    await user.click(within(mine).getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(within(mine).getByRole('status')).toHaveTextContent('Signature removed.')
    })
    expect(within(mine).getByRole('listitem')).toHaveTextContent('Short · Default')
  })

  it('are kept as they are when the editor cannot hold them, until written again', async () => {
    const user = userEvent.setup()
    const card = '<div style="padding:4px"><p style="color:#c00">Me</p></div>'
    const fetchMock = stub(card)
    const mine = await open('me@work.example')
    await user.click(await within(mine).findByRole('button', { name: 'Edit the signature Full' }))
    expect(within(mine).getByRole('img', { name: 'Me' })).toBeInTheDocument()
    expect(within(mine).queryByRole('textbox', { name: 'Text' })).not.toBeInTheDocument()
    await user.type(within(mine).getByRole('textbox', { name: 'Name' }), ' card')
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `${PATH}/1`)).toEqual([{ name: 'Full card', html: card, default: true }])
    })

    await user.click(await within(mine).findByRole('button', { name: 'Edit the signature Full card' }))
    await user.click(within(mine).getByRole('button', { name: 'Write it again' }))
    await user.click(await text(mine))
    await user.keyboard('Me')
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    await waitFor(() => {
      expect(bodiesTo(fetchMock, `${PATH}/1`).at(-1)).toEqual({ name: 'Full card', html: '<p style="margin: 0px;">Me</p>', default: true })
    })
  })

  it('embed a small image, and refuse a big one or another file', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const fetchMock = stub()
    const mine = await open('me@work.example')
    await user.click(within(mine).getByRole('button', { name: 'Edit the signature Full' }))
    await text(mine)
    const input = within(mine).getByLabelText('Add an image', { selector: 'input' })
    await user.upload(input, new File([new Uint8Array(100 * 1024 + 1)], 'big.png', { type: 'image/png' }))
    expect(within(mine).getByRole('alert')).toHaveTextContent('100 KB')
    await user.upload(input, new File(['x'], 'logo.svg', { type: 'image/svg+xml' }))
    expect(within(mine).getByRole('alert')).toHaveTextContent('only PNG')
    await user.upload(input, new File(['logo'], 'logo.png', { type: 'image/png' }))
    await waitFor(() => {
      expect(within(mine).queryByRole('alert')).not.toBeInTheDocument()
    })
    await user.click(within(mine).getByRole('button', { name: 'Save signature' }))
    const html = await waitFor(() => {
      const [saved] = bodiesTo(fetchMock, `${PATH}/1`) as { html: string }[]
      expect(saved?.html).toContain('<img src="data:image/png;base64,bG9nbw==" alt="" style="max-width: 100%; height: auto;">')
      return saved?.html ?? ''
    })
    expect(html).toContain('Me, <strong>at work</strong>')

    // Opened again, it is still the editor's to change.
    await user.click(await within(mine).findByRole('button', { name: 'Edit the signature Full' }))
    expect((await text(mine)).querySelector('img[src]')).toHaveAttribute('src', 'data:image/png;base64,bG9nbw==')
  })
})
