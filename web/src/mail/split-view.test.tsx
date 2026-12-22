import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LG_QUERY, MD_QUERY, SPLIT_QUERY, SPLIT_ROOM_QUERY, TOUCH_QUERY } from '@/lib/media-query.ts'
import { expectNoAxeViolations } from '@/test/axe.ts'
import { type FakeMailState, HOME, messageItem, messageView, stubMailApi, WORK } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

import { layoutOf, splitChoice } from './mail-layout.ts'

const STORED = 'mailroom.ui.mail.splitView'
const inbox = Array.from({ length: 3 }, (_, index) => messageItem(WORK, 'INBOX', 10 - index))
const opened = inbox[1] ?? messageItem(WORK, 'INBOX', 0)

function state(): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 3 }],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': inbox, '2/INBOX': [] },
    views: { [opened.ref]: messageView(opened) },
  }
}

function screenMatching(...queries: string[]): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: queries.includes(query),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}
const UPRIGHT = [TOUCH_QUERY, MD_QUERY, SPLIT_QUERY, SPLIT_ROOM_QUERY]

const main = (): HTMLElement => screen.getByRole('main')
const back = (): HTMLElement | null => screen.queryByRole('link', { name: 'Back to the list' })

async function openMessage(): Promise<void> {
  const list = await screen.findByRole('list', { name: 'Messages' })
  await userEvent.click(within(list).getByRole('link', { name: /Message 9/ }))
  expect(await screen.findByRole('heading', { name: 'Message 9' })).toBeInTheDocument()
}

/** Opens the header's ⋮ menu; the search form has a *More options* of its own. */
async function openMenu(): Promise<void> {
  const header = (await screen.findByRole('button', { name: 'Folders' })).closest('header') ?? document.body
  await userEvent.click(within(header).getByRole('button', { name: 'More options' }))
}

async function chooseSplit(): Promise<void> {
  await openMenu()
  await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Split view' }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the mail layout', () => {
  const tablet = { wide: true, touch: true, splittable: true, roomy: true }

  it('is the desktop on a wide screen with a mouse, whatever the choice', () => {
    expect(layoutOf('off', { ...tablet, touch: false })).toBe('desktop')
    expect(layoutOf('on', { ...tablet, touch: false })).toBe('desktop')
  })

  it('splits a tablet in either orientation, unless turned off', () => {
    expect(layoutOf('auto', tablet)).toBe('split')
    expect(layoutOf('auto', { ...tablet, wide: false })).toBe('split')
    expect(layoutOf('off', tablet)).toBe('single')
  })

  it('splits a phone on its side only when asked, and one upright never', () => {
    const phone = { wide: false, touch: true, splittable: true, roomy: false }
    expect(layoutOf('auto', phone)).toBe('single')
    expect(layoutOf('on', phone)).toBe('split')
    expect(layoutOf('on', { ...phone, splittable: false })).toBe('single')
  })

  it('goes back to auto when a choice asks for what auto does', () => {
    expect(splitChoice(true, true)).toBe('auto')
    expect(splitChoice(false, true)).toBe('off')
    expect(splitChoice(true, false)).toBe('on')
    expect(splitChoice(false, false)).toBe('auto')
  })
})

describe('the split view', () => {
  it.each([
    ['upright', UPRIGHT],
    ['on its side', [...UPRIGHT, LG_QUERY]],
  ])('on a tablet %s, opens a message beside the list, under the header', async (_, queries) => {
    screenMatching(...queries)
    stubMailApi(state())
    renderMailApp('/mail')
    await openMessage()

    expect(main()).toHaveAttribute('data-mail-layout', 'split')
    expect(back()).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Messages' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Folders' })).toBeVisible()
    expect(screen.getByRole('separator', { name: 'Resize the message list' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('keeps the list and the header beside the composer', async () => {
    screenMatching(...UPRIGHT)
    stubMailApi(state())
    renderMailApp('/mail')
    const list = await screen.findByRole('list', { name: 'Messages' })
    await userEvent.click(screen.getByRole('button', { name: 'Compose' }))

    expect(await screen.findByRole('button', { name: 'Send' })).toBeInTheDocument()
    expect(list).toBeVisible()
    expect(screen.getByRole('button', { name: 'Folders' })).toBeVisible()
  })

  it('is turned off and on from the menu, kept for this device, the message staying open', async () => {
    screenMatching(...UPRIGHT)
    stubMailApi(state())
    renderMailApp('/mail')
    await openMessage()
    await chooseSplit()

    expect(main()).toHaveAttribute('data-mail-layout', 'single')
    expect(window.localStorage.getItem(STORED)).toBe('"off"')
    expect(screen.getByRole('heading', { name: 'Message 9' })).toBeInTheDocument()
    await userEvent.click(back() ?? document.body)
    await chooseSplit()
    expect(main()).toHaveAttribute('data-mail-layout', 'split')
    expect(window.localStorage.getItem(STORED)).toBe('"auto"')
  })

  it('is turned on from the command palette on a phone on its side', async () => {
    screenMatching(TOUCH_QUERY, MD_QUERY, SPLIT_QUERY)
    stubMailApi(state())
    renderMailApp('/mail')
    await screen.findByRole('list', { name: 'Messages' })
    expect(main()).toHaveAttribute('data-mail-layout', 'single')

    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    await userEvent.type(within(await screen.findByRole('dialog')).getByRole('combobox'), 'split view')
    await userEvent.click(await screen.findByRole('option', { name: /Turn on the split view/ }))
    expect(main()).toHaveAttribute('data-mail-layout', 'split')
    expect(window.localStorage.getItem(STORED)).toBe('"on"')
  })

  it('is not offered on a phone upright', async () => {
    screenMatching(TOUCH_QUERY)
    stubMailApi(state())
    renderMailApp('/mail')
    await openMenu()
    expect(screen.getByRole('menuitem', { name: 'Refresh' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Split view' })).not.toBeInTheDocument()
  })
})
