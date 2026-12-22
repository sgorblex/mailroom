import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeBroadcastChannel, stubBroadcastChannel } from '@/test/fake-broadcast-channel.ts'
import { FakeEventSource, stubEventSource } from '@/test/fake-event-source.ts'
import { FakeNotification, stubNotification, stubRefusingNotification } from '@/test/fake-notification.ts'
import { HOME, messageItem, messageView, queriesTo, stubMailApi, WORK, type FakeMailState } from '@/test/fake-mail-api.ts'
import { renderMailApp } from '@/test/mail-app.tsx'

import { notificationAccess } from './notification-choice.ts'
import { ANSWER_MS } from './viewing-channel.ts'

const push = vi.hoisted(() => ({ active: false, hideContent: false }))
vi.mock('@/push/push.ts', async (original) => ({
  ...(await original<typeof import('@/push/push.ts')>()),
  pushHere: () => Promise.resolve({ active: push.active, hideContent: push.hideContent }),
}))

const fresh = [messageItem(WORK, 'INBOX', 12), messageItem(WORK, 'INBOX', 11)]
const archived = messageItem(WORK, 'Archive', 3, { subject: 'Filed' })

function state(fields: Partial<FakeMailState> = {}): FakeMailState {
  return {
    accounts: [WORK, HOME],
    folders: {
      [WORK]: [
        { path: 'INBOX', role: 'inbox', unread: 2, total: 2 },
        { path: 'Archive', role: 'archive', unread: 0, total: 1 },
      ],
      [HOME]: [{ path: 'INBOX', role: 'inbox', unread: 0, total: 0 }],
    },
    messages: { '1/INBOX': fresh, '1/Archive': [archived], '2/INBOX': [] },
    views: Object.fromEntries([...fresh, archived].map((item) => [item.ref, messageView(item)])),
    ...fields,
  }
}

const newMail = (folder = 'INBOX', count = 2): Record<string, unknown> => ({
  account: WORK,
  folder,
  count,
  messages: fresh.map((item, index) => ({ ref: item.ref, sender: item.from.name, subject: item.subject, ...(index === 0 ? { preview: 'See you' } : {}) })),
})

/** The mail screen at `path`, its stream open and on the folder shown. */
async function streaming(path: string): Promise<FakeEventSource> {
  renderMailApp(path)
  await screen.findByRole('list', { name: 'Messages' })
  const source = await waitFor(() => {
    const current = FakeEventSource.current()
    if (current === undefined) {
      throw new Error('no stream open')
    }
    return current
  })
  act(() => {
    source.open()
  })
  const folder = new URL(path, 'http://mailroom.test').searchParams.get('folder') ?? ''
  await waitFor(() => {
    const moved = vi.mocked(fetch).mock.calls.some(
      ([url, init]) =>
        typeof url === 'string' && url.endsWith('/events/interest') && typeof init?.body === 'string' && init.body.includes(`"folder":"${folder}"`),
    )
    expect(source.url.includes(`folder=${folder}`) || moved).toBe(true)
  })
  return source
}

/** Another tab on the channel, which says it shows `shows()` when asked. */
function otherTab(shows: () => { account: number; folder: string } | null): FakeBroadcastChannel {
  const other = new FakeBroadcastChannel('mailroom-viewing')
  other.addEventListener('message', (message) => {
    const asked = (message as MessageEvent<{ ask?: string; account?: number; folder?: string }>).data
    const shown = shows()
    if (asked.ask !== undefined && shown !== null && shown.account === asked.account && shown.folder === asked.folder) {
      other.postMessage({ answer: asked.ask })
    }
  })
  return other
}

function send(source: FakeEventSource, data: Record<string, unknown>): void {
  act(() => {
    source.send('new_mail', data)
  })
}

const shown = (): { title: string; body: string | undefined; tag: string | undefined }[] =>
  FakeNotification.instances.map(({ title, body, tag }) => ({ title, body, tag }))

let focused = false

beforeEach(() => {
  focused = false
  push.active = false
  push.hideContent = false
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  stubEventSource()
  stubBroadcastChannel()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('desktop notifications', () => {
  it("shows each new message's sender, subject and preview, tagged by its ref", async () => {
    stubNotification('granted')
    stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await waitFor(() => {
      expect(shown()).toEqual([
        { title: 'Sender 12 · work', body: 'Message 12\nSee you', tag: `mailroom:${fresh[0]?.ref ?? ''}` },
        { title: 'Sender 11 · work', body: 'Message 11', tag: `mailroom:${fresh[1]?.ref ?? ''}` },
      ])
    })
  })

  it('names no account to a user of a single one', async () => {
    stubNotification('granted')
    stubMailApi(state({ accounts: [WORK] }))
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await waitFor(() => {
      expect(shown().map(({ title }) => title)).toEqual(['Sender 12', 'Sender 11'])
    })
  })

  it("says only that mail came where this browser's device hides content", async () => {
    stubNotification('granted')
    push.hideContent = true
    stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, { account: WORK, folder: 'INBOX', count: 7, messages: [{ ref: fresh[0]?.ref, sender: 'Ada', subject: 'Plans' }] })
    await waitFor(() => {
      expect(shown().map(({ title, body }) => [title, body])).toEqual([
        ['New message', undefined],
        ['New messages', undefined],
      ])
    })
  })

  it('sums up past the messages the event names, and fills in an empty sender or subject', async () => {
    stubNotification('granted')
    stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, { account: WORK, folder: 'INBOX', count: 7, messages: [{ ref: fresh[0]?.ref, sender: '', subject: '' }] })
    await waitFor(() => {
      expect(shown().map(({ title, body }) => [title, body])).toEqual([
        ['(unknown sender) · work', '(no subject)'],
        ['7 new messages · work', undefined],
      ])
    })
  })

  it('stays quiet for the folder the focused tab shows, not once the tab loses focus', async () => {
    stubNotification('granted')
    const fetchMock = stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=INBOX')

    focused = true
    send(source, newMail())
    send(source, newMail('Archive'))
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(1)
    })
    expect(shown()).toEqual([])

    focused = false
    send(source, newMail())
    await waitFor(() => {
      expect(shown()).toHaveLength(2)
    })
  })

  it('stays quiet for the folder another focused tab says it shows, asking again for each event', async () => {
    stubNotification('granted')
    const fetchMock = stubMailApi(state())
    let showing: { account: number; folder: string } | null = { account: WORK, folder: 'INBOX' }
    otherTab(() => showing)
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    send(source, newMail('Archive'))
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(1)
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, ANSWER_MS + 50)))
    expect(shown()).toEqual([])

    // It went quiet (blurred, closed, crashed, asleep): nothing it said before holds.
    showing = null
    send(source, newMail())
    await waitFor(() => {
      expect(shown()).toHaveLength(2)
    })
  })

  it("answers another tab's question only while focused on that folder", async () => {
    stubNotification('granted')
    stubMailApi(state())
    const other = new FakeBroadcastChannel('mailroom-viewing')
    await streaming('/mail?account=1&folder=INBOX')

    const ask = (id: string, folder: string): void => {
      act(() => {
        other.postMessage({ ask: id, account: WORK, folder })
      })
    }
    ask('blurred', 'INBOX')
    focused = true
    ask('focused', 'INBOX')
    ask('another', 'Archive')
    expect(other.received).toEqual([{ answer: 'focused' }])
  })

  it('keeps to the focused tab alone without BroadcastChannel', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    stubNotification('granted')
    const fetchMock = stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=INBOX')

    focused = true
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    send(source, newMail())
    send(source, newMail('Archive'))
    await waitFor(() => {
      expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(1)
    })
    expect(shown()).toEqual([])

    focused = false
    send(source, newMail())
    await waitFor(() => {
      expect(shown()).toHaveLength(2)
    })
  })

  it("follows the user's folder choice", async () => {
    stubNotification('granted')
    stubMailApi(state({ notifications: { [WORK]: ['Archive'] } }))
    const source = await streaming('/mail?account=1&folder=INBOX')

    send(source, newMail())
    send(source, newMail('Archive'))
    await waitFor(() => {
      expect(shown()).toHaveLength(2)
    })
    send(source, { ...newMail(), account: HOME, messages: [{ ref: 'home-ref', sender: 'Someone', subject: 'Hi' }], count: 1 })
    await waitFor(() => {
      expect(shown().at(-1)?.title).toBe('Someone · home')
    })
  })

  it('shows nothing, nor reads the choice, without permission', async () => {
    stubNotification('default')
    const fetchMock = stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await act(() => Promise.resolve())
    expect(shown()).toEqual([])
    expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(0)
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })

  it('shows nothing where the browser refuses to construct one, and says so from then on', async () => {
    stubRefusingNotification('granted')
    const fetchMock = stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await waitFor(() => {
      expect(notificationAccess()).toBe('unsupported')
    })
    expect(shown()).toEqual([])
    const reads = queriesTo(fetchMock, '/api/v1/mail/notifications').length
    send(source, newMail())
    await act(() => Promise.resolve())
    expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(reads)
  })

  it('focuses the tab and opens the message on a click', async () => {
    stubNotification('granted')
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined)
    stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await waitFor(() => {
      expect(shown()).toHaveLength(2)
    })
    act(() => {
      FakeNotification.instances[1]?.click()
    })
    expect(focus).toHaveBeenCalled()
    expect(FakeNotification.instances[1]?.closed).toBe(true)
    await waitFor(() => {
      expect(screen.getByRole('article')).toHaveTextContent('Body of Message 11')
    })
  })

  it('leaves new mail to the service worker while pushes reach this browser', async () => {
    stubNotification('granted')
    push.active = true
    const fetchMock = stubMailApi(state())
    const source = await streaming('/mail?account=1&folder=Archive')

    send(source, newMail())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(shown()).toEqual([])
    expect(queriesTo(fetchMock, '/api/v1/mail/notifications')).toHaveLength(0)
  })

  it('shows them through the service worker where the page cannot construct one (Chrome for Android)', async () => {
    stubRefusingNotification('granted')
    const showNotification = vi.fn(() => Promise.resolve())
    vi.stubGlobal('isSecureContext', true)
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: () => Promise.resolve({ showNotification }) },
    })
    try {
      stubMailApi(state())
      expect(notificationAccess()).toBe('granted')
      const source = await streaming('/mail?account=1&folder=Archive')

      send(source, newMail())
      await waitFor(() => {
        expect(showNotification).toHaveBeenCalledTimes(2)
      })
      const ref = fresh[0]?.ref ?? ''
      expect(showNotification).toHaveBeenNthCalledWith(1, 'Sender 12 · work', {
        body: 'Message 12\nSee you',
        tag: `mailroom:${ref}`,
        data: { url: `/mail?account=1&folder=INBOX&message=${encodeURIComponent(ref)}` },
      })
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
  })
})
